import {
  codeGraphToolCatalog,
  type createCodeGraphTools
} from '../official-memory/code-graph-tools.js'
import { askUserToolCatalog, createAskUserTool } from '../user-requests/model-tool.js'
import type { UserRequests } from '../user-requests/user-requests.js'
import { z } from 'zod'
import { modelResponseActivity } from './model-response-activity.js'
import {
  createTencentReadTools,
  tencentReadToolCatalog,
  TencentReadResultSchema
} from '../official-memory/read-tools.js'
import {
  CloudSecretToolResultSchema,
  AskUserResultSchema,
  LocalDispatchToolResultSchema,
  SuggestWorkspaceRepositoriesToolResultSchema
} from '@orca-cloud/project-assistant-contract'
import {
  createLocalDispatchTool,
  localDispatchToolCatalog,
  type LocalDispatchToolSession
} from '../project-domain/local-dispatch-model-tool.js'
import {
  createSuggestWorkspaceRepositoriesTool,
  suggestWorkspaceRepositoriesToolCatalog
} from '../project-domain/suggest-workspace-repositories-tool.js'
import { Agent } from '@mastra/core/agent'
import type { CoreMessage } from '@mastra/core/llm'
import { noopLogger } from '@mastra/core/logger'
import { createAnthropic } from '@ai-sdk/anthropic'
import {
  ConversationSchema,
  ContextVersionSchema,
  MessageSchema,
  SnapshotSchema,
  UsageSchema,
  type Conversation,
  type Snapshot,
  type ModelInput
} from '@orca-cloud/project-assistant-contract'
import type { ModelPort, ModelStreamEvent } from '../ports/model.js'
import {
  StructuredExtractionSchema,
  checkedCheckout,
  checkedExtraction,
  extractionInput
} from './context-extraction.js'
import { parseModelConfiguration, type ModelConfiguration } from './model-configuration.js'
import { INVALID_MODEL_INPUT, modelError } from './model-errors.js'
import {
  checkedModelFetch,
  resolveMessageImage,
  type MessageImageResolver
} from './model-request.js'
import { countModelTokens } from './token-counter.js'
import {
  cloudSecretToolCatalog,
  createCloudSecretModelTools
} from '../cloud-secrets/model-tools.js'
import type { CloudSecretToolSession } from '../cloud-secrets/credential-domain.js'
import { finalRequestTransport, type FinalRequestReceipt } from './final-request-gate.js'
import { checkedSecretModelFetch } from './secret-model-request.js'

export function modelAgent(options: {
  input: ModelInput
  configuration: ModelConfiguration
  transport: typeof fetch
  controller: AbortController
  format: 'text' | 'structured'
  askUserTools?: ReturnType<typeof createAskUserTool>
  secretTools?: ReturnType<typeof createCloudSecretModelTools>
  localDispatchTools?: ReturnType<typeof createLocalDispatchTool>
  repositorySuggestionTools?: ReturnType<typeof createSuggestWorkspaceRepositoriesTool>
  repositoryTools?: ReturnType<typeof createCodeGraphTools>
  readTools?: ReturnType<typeof createTencentReadTools>
  resolveImage?: MessageImageResolver
}) {
  const { input, configuration, transport, controller, format } = options
  const executed = () => [
    ...(options.askUserTools?.executed ?? []),
    ...(options.secretTools?.executed ?? []),
    ...(options.localDispatchTools?.executed ?? []),
    ...(options.repositorySuggestionTools?.executed ?? []),
    ...(options.readTools?.executed ?? []),
    ...(options.repositoryTools?.executed ?? [])
  ]
  const withTools = Boolean(
    options.askUserTools ||
    options.secretTools ||
    options.localDispatchTools ||
    options.repositorySuggestionTools ||
    options.readTools ||
    options.repositoryTools
  )
  const provider = createAnthropic({
    apiKey: configuration.apiKey,
    baseURL: configuration.baseUrl,
    fetch: withTools
      ? checkedSecretModelFetch({
          input,
          baseUrl: configuration.baseUrl,
          transport,
          executed,
          catalog: [
            ...(options.askUserTools ? askUserToolCatalog(input.model) : []),
            ...(options.secretTools ? cloudSecretToolCatalog(input.model) : []),
            ...(options.localDispatchTools
              ? localDispatchToolCatalog(input.model, options.localDispatchTools.mode)
              : []),
            ...(options.repositorySuggestionTools
              ? suggestWorkspaceRepositoriesToolCatalog(input.model)
              : []),
            ...(options.readTools ? tencentReadToolCatalog(input.model) : []),
            ...(options.repositoryTools ? codeGraphToolCatalog(input.model) : [])
          ],
          receiptSchema: z.union([
            AskUserResultSchema,
            CloudSecretToolResultSchema,
            LocalDispatchToolResultSchema,
            SuggestWorkspaceRepositoriesToolResultSchema,
            TencentReadResultSchema
          ]),
          timeoutMs: configuration.timeoutMs,
          abort: () => controller.abort(),
          resolveImage: options.resolveImage
        })
      : checkedModelFetch({
          input,
          baseUrl: configuration.baseUrl,
          transport,
          abort: () => controller.abort(),
          format,
          resolveImage: options.resolveImage
        })
  })
  const agent = new Agent({
    id: 'project-assistant',
    name: 'Project assistant',
    instructions: input.system,
    model: provider(input.model),
    maxRetries: 0,
    ...(withTools
      ? {
          tools: {
            ...options.askUserTools?.tools,
            ...options.secretTools?.tools,
            ...options.localDispatchTools?.tools,
            ...options.repositorySuggestionTools?.tools,
            ...options.readTools?.tools,
            ...options.repositoryTools?.tools
          }
        }
      : {})
  })
  agent.__setLogger(noopLogger)
  return agent
}

export function agentMessages(
  input: ModelInput,
  resolveImage?: MessageImageResolver
): CoreMessage[] {
  return input.messages.map((message) => {
    if (message.role === 'user' && message.images?.length) {
      return {
        role: 'user' as const,
        content: [
          { type: 'text' as const, text: message.content },
          ...message.images.map((image) => {
            const resolved = resolveMessageImage(image, resolveImage)
            return {
              type: 'image' as const,
              image: resolved.data,
              mimeType: resolved.mediaType
            }
          })
        ]
      }
    }
    return message.role === 'user'
      ? { role: 'user', content: message.content }
      : { role: 'assistant', content: message.content }
  })
}

export function executionOptions(
  conversation: Conversation,
  signal: AbortSignal,
  input: ModelInput
) {
  return {
    abortSignal: signal,
    maxSteps: 1,
    modelSettings: { maxOutputTokens: input.maxOutputTokens, maxRetries: 0 },
    memory: {
      thread: conversation.threadId,
      resource: conversation.resourceId,
      options: {
        lastMessages: 0,
        readOnly: true,
        semanticRecall: false,
        workingMemory: { enabled: false }
      }
    }
  }
}

export function createMastraModelPort(options: {
  conversation: Conversation
  configuration: ModelConfiguration
  transport?: typeof fetch
  finalRequestGate?: {
    inputLimit: number
    windowLimit: number
    persist: (snapshot: Snapshot, receipt: FinalRequestReceipt) => Promise<void>
  }
  askUserSession?: () => ReturnType<UserRequests['forClaim']> | undefined
  secretSession?: () => CloudSecretToolSession | undefined
  localDispatchSession?: () => LocalDispatchToolSession | undefined
  repositorySuggestionTools?: (
    signal: AbortSignal
  ) => ReturnType<typeof createSuggestWorkspaceRepositoriesTool>
  repositoryTools?: (signal: AbortSignal) => ReturnType<typeof createCodeGraphTools>
  readTools?: (signal: AbortSignal) => ReturnType<typeof createTencentReadTools>
  resolveImage?: MessageImageResolver
}): ModelPort {
  const conversation = ConversationSchema.parse(options.conversation)
  const configuration = parseModelConfiguration(options.configuration)
  const transport = options.transport ?? fetch
  return {
    async extract(request) {
      const message = MessageSchema.safeParse(request.message)
      const context = ContextVersionSchema.safeParse(request.context)
      if (
        !message.success ||
        !context.success ||
        message.data.author.kind !== 'user' ||
        message.data.conversationId !== conversation.id ||
        context.data.projectId !== conversation.projectId
      ) {
        return { kind: 'error', error: INVALID_MODEL_INPUT }
      }
      const controller = new AbortController()
      const deadline = AbortSignal.timeout(configuration.timeoutMs)
      const signal = AbortSignal.any([request.signal, controller.signal, deadline])
      try {
        signal.throwIfAborted()
        const input = extractionInput({
          message: message.data,
          context: context.data,
          configuration
        })
        const response = await modelAgent({
          input,
          configuration,
          transport,
          controller,
          format: 'structured'
        }).generate(agentMessages(input), {
          ...executionOptions(conversation, signal, input),
          providerOptions: { anthropic: { structuredOutputMode: 'outputFormat' } },
          structuredOutput: {
            schema: StructuredExtractionSchema,
            jsonPromptInjection: false,
            errorStrategy: 'strict'
          }
        })
        signal.throwIfAborted()
        if (response.finishReason !== 'stop') throw new Error('Incomplete extraction')
        const checkout = checkedCheckout(response.object?.checkout, message.data.text)
        return {
          kind: 'ok',
          value: {
            ...(checkout ? { checkout } : {}),
            extraction: checkedExtraction(response.object?.result, message.data, context.data),
            usage: UsageSchema.parse({
              inputTokens: response.usage.inputTokens,
              outputTokens: response.usage.outputTokens
            })
          }
        }
      } catch {
        return { kind: 'error', error: modelError(deadline, request.signal) }
      }
    },
    countTokens(request) {
      return countModelTokens({
        ...request,
        configuration,
        transport,
        resolveImage: options.resolveImage,
        ...(options.askUserSession?.() ||
        options.secretSession?.() ||
        options.localDispatchSession?.() ||
        options.readTools ||
        options.repositoryTools
          ? {
              tools: [
                ...(options.askUserSession?.() ? askUserToolCatalog(configuration.model) : []),
                ...(options.secretSession?.() ? cloudSecretToolCatalog(configuration.model) : []),
                ...(options.localDispatchSession?.()
                  ? localDispatchToolCatalog(
                      configuration.model,
                      options.localDispatchSession()?.mode
                    )
                  : []),
                ...(options.readTools ? tencentReadToolCatalog(configuration.model) : []),
                ...(options.repositoryTools ? codeGraphToolCatalog(configuration.model) : [])
              ]
            }
          : {})
      })
    },
    async *stream(request): AsyncIterable<ModelStreamEvent> {
      const snapshot = SnapshotSchema.safeParse(request.snapshot)
      if (
        !snapshot.success ||
        snapshot.data.projectId !== conversation.projectId ||
        snapshot.data.context.projectId !== conversation.projectId ||
        snapshot.data.currentMessage.conversationId !== conversation.id ||
        snapshot.data.currentMessage.author.kind !== 'user' ||
        snapshot.data.currentMessage.author.subject !== snapshot.data.subject ||
        snapshot.data.history.some((message) => message.conversationId !== conversation.id) ||
        snapshot.data.input.model !== configuration.model
      ) {
        yield { kind: 'error', error: INVALID_MODEL_INPUT }
        return
      }
      const controller = new AbortController()
      const deadline = AbortSignal.timeout(configuration.timeoutMs)
      const finalRequestGate = options.finalRequestGate
      const secretSession = options.secretSession?.()
      const askUserSession = options.askUserSession?.()
      const localDispatchSession = options.localDispatchSession?.()
      const signal = AbortSignal.any([
        request.signal,
        controller.signal,
        ...(secretSession || askUserSession ? [] : [deadline])
      ])
      try {
        signal.throwIfAborted()
        const input = snapshot.data.input
        const output = await modelAgent({
          input,
          configuration,
          transport: finalRequestGate
            ? finalRequestTransport({
                ...configuration,
                transport,
                inputLimit: finalRequestGate.inputLimit,
                windowLimit: finalRequestGate.windowLimit,
                authorizeAndPersist: (receipt) => finalRequestGate.persist(snapshot.data, receipt)
              })
            : transport,
          controller,
          format: 'text',
          ...(askUserSession ? { askUserTools: createAskUserTool(askUserSession, signal) } : {}),
          ...(localDispatchSession
            ? { localDispatchTools: createLocalDispatchTool(localDispatchSession, signal) }
            : {}),
          ...(options.repositorySuggestionTools
            ? { repositorySuggestionTools: options.repositorySuggestionTools(signal) }
            : {}),
          ...(options.repositoryTools ? { repositoryTools: options.repositoryTools(signal) } : {}),
          ...(options.readTools ? { readTools: options.readTools(signal) } : {}),
          ...(secretSession
            ? { secretTools: createCloudSecretModelTools(secretSession, signal) }
            : {}),
          resolveImage: options.resolveImage
        }).stream(agentMessages(input, options.resolveImage), {
          ...executionOptions(conversation, signal, input),
          ...(askUserSession ||
          secretSession ||
          localDispatchSession ||
          options.repositorySuggestionTools ||
          options.readTools ||
          options.repositoryTools
            ? { maxSteps: 8 }
            : {})
        })
        let finished = false
        let step = 0
        for await (const chunk of output.fullStream) {
          signal.throwIfAborted()
          if (chunk.type === 'step-start') step++
          const activity = modelResponseActivity(chunk, step)
          if (activity) yield { kind: 'activity', activity }
          else if (chunk.type === 'text-delta') yield { kind: 'delta', text: chunk.payload.text }
          else if (chunk.type === 'error') throw new Error('Provider stream failed')
          else if (chunk.type === 'finish') {
            const reason = chunk.payload.stepResult.reason
            if (reason !== 'stop' && reason !== 'length') throw new Error('Unexpected model finish')
            const usage = UsageSchema.parse({
              inputTokens: chunk.payload.output.usage.inputTokens,
              outputTokens: chunk.payload.output.usage.outputTokens
            })
            finished = true
            yield { kind: 'finished', reason: reason === 'stop' ? 'complete' : 'length', usage }
          }
        }
        if (!finished) throw new Error('Provider stream disconnected')
      } catch {
        yield { kind: 'error', error: modelError(deadline, request.signal) }
      } finally {
        controller.abort()
      }
    }
  }
}
