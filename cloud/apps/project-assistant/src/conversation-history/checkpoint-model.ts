import type { Conversation, ModelInput } from '@orca-cloud/project-assistant-contract'
import type { ModelPort } from '../ports/model.js'
import type { ModelConfiguration } from '../conversation-agent/model-configuration.js'
import { agentMessages, executionOptions, modelAgent } from '../conversation-agent/mastra-model.js'
import { countModelTokens } from '../conversation-agent/token-counter.js'
import { CheckpointContentSchema } from './checkpoint-contract.js'

export type CheckpointModel = Pick<ModelPort, 'countTokens'> & {
  summarize(input: { input: ModelInput; signal: AbortSignal }): Promise<unknown>
}
export function createCheckpointModel(options: {
  conversation: Conversation
  configuration: ModelConfiguration
  transport?: typeof fetch
}): CheckpointModel {
  const transport = options.transport ?? fetch
  return {
    countTokens: (request) =>
      countModelTokens({ ...request, configuration: options.configuration, transport }),
    async summarize(request) {
      const controller = new AbortController()
      const signal = AbortSignal.any([
        request.signal,
        controller.signal,
        AbortSignal.timeout(options.configuration.timeoutMs)
      ])
      try {
        signal.throwIfAborted()
        const response = await modelAgent({
          input: request.input,
          configuration: options.configuration,
          transport,
          controller,
          format: 'structured'
        }).generate(agentMessages(request.input), {
          ...executionOptions(options.conversation, signal, request.input),
          providerOptions: { anthropic: { structuredOutputMode: 'outputFormat' } },
          structuredOutput: {
            schema: CheckpointContentSchema,
            jsonPromptInjection: false,
            errorStrategy: 'strict'
          }
        })
        signal.throwIfAborted()
        if (response.finishReason !== 'stop') throw new Error('Incomplete conversation checkpoint')
        return CheckpointContentSchema.parse(response.object)
      } finally {
        controller.abort()
      }
    }
  }
}
