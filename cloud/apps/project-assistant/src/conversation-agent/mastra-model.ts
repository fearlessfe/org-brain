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
  type ModelInput
} from '@orca-cloud/project-assistant-contract'
import type { ModelPort, ModelStreamEvent } from '../ports/model.js'
import {
  StructuredExtractionSchema,
  checkedExtraction,
  extractionInput
} from './context-extraction.js'
import { parseModelConfiguration, type ModelConfiguration } from './model-configuration.js'
import { INVALID_MODEL_INPUT, modelError } from './model-errors.js'
import { checkedModelFetch } from './model-request.js'
import { countModelTokens } from './token-counter.js'
import {
  cloudSecretToolCatalog,
  createCloudSecretModelTools
} from '../cloud-secrets/model-tools.js'
import type { CloudSecretToolSession } from '../cloud-secrets/credential-domain.js'
import { checkedSecretModelFetch } from './secret-model-request.js'

export function modelAgent(options: {
  input: ModelInput
  configuration: ModelConfiguration
  transport: typeof fetch
  controller: AbortController
  format: 'text' | 'structured'
  secretTools?: ReturnType<typeof createCloudSecretModelTools>
}) {
  const { input, configuration, transport, controller, format } = options
  const provider = createAnthropic({
    apiKey: configuration.apiKey,
    baseURL: configuration.baseUrl,
    fetch: options.secretTools
      ? checkedSecretModelFetch({
          input,
          baseUrl: configuration.baseUrl,
          transport,
          executed: options.secretTools.executed,
          timeoutMs: configuration.timeoutMs,
          abort: () => controller.abort()
        })
      : checkedModelFetch({
          input,
          baseUrl: configuration.baseUrl,
          transport,
          abort: () => controller.abort(),
          format
        })
  })
  const agent = new Agent({
    id: 'project-assistant',
    name: 'Project assistant',
    instructions: input.system,
    model: provider(input.model),
    maxRetries: 0,
    ...(options.secretTools ? { tools: options.secretTools.tools } : {})
  })
  agent.__setLogger(noopLogger)
  return agent
}

export function agentMessages(input: ModelInput): CoreMessage[] {
  return input.messages.map((message) =>
    message.role === 'user'
      ? { role: 'user', content: message.content }
      : { role: 'assistant', content: message.content }
  )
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
  secretSession?: () => CloudSecretToolSession | undefined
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
        return {
          kind: 'ok',
          value: {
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
        ...(options.secretSession?.() ? { tools: cloudSecretToolCatalog(configuration.model) } : {})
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
      const secretSession = options.secretSession?.()
      const signal = AbortSignal.any([
        request.signal,
        controller.signal,
        ...(secretSession ? [] : [deadline])
      ])
      try {
        signal.throwIfAborted()
        const input = snapshot.data.input
        const output = await modelAgent({
          input,
          configuration,
          transport,
          controller,
          format: 'text',
          ...(secretSession
            ? { secretTools: createCloudSecretModelTools(secretSession, signal) }
            : {})
        }).stream(agentMessages(input), {
          ...executionOptions(conversation, signal, input),
          ...(secretSession ? { maxSteps: 8 } : {})
        })
        let finished = false
        for await (const chunk of output.fullStream) {
          signal.throwIfAborted()
          if (chunk.type === 'text-delta') yield { kind: 'delta', text: chunk.payload.text }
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
