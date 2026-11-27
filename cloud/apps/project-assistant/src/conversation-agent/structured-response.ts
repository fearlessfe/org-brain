import type { Conversation, ModelInput } from '@orca-cloud/project-assistant-contract'
import type { z } from 'zod'
import { agentMessages, executionOptions, modelAgent } from './mastra-model.js'
import type { ModelConfiguration } from './model-configuration.js'

export async function structuredResponse<T extends z.ZodTypeAny>(options: {
  conversation: Conversation
  configuration: ModelConfiguration
  transport?: typeof fetch
  input: ModelInput
  signal: AbortSignal
  schema: T
}): Promise<z.infer<T>> {
  const controller = new AbortController()
  const signal = AbortSignal.any([
    options.signal,
    controller.signal,
    AbortSignal.timeout(options.configuration.timeoutMs)
  ])
  try {
    signal.throwIfAborted()
    const response = await modelAgent({
      ...options,
      transport: options.transport ?? fetch,
      controller,
      format: 'structured'
    }).generate(agentMessages(options.input), {
      ...executionOptions(options.conversation, signal, options.input),
      providerOptions: { anthropic: { structuredOutputMode: 'outputFormat' } },
      structuredOutput: {
        schema: options.schema,
        jsonPromptInjection: false,
        errorStrategy: 'strict'
      }
    })
    signal.throwIfAborted()
    if (response.finishReason !== 'stop') throw new Error('Incomplete structured response')
    return options.schema.parse(response.object)
  } finally {
    controller.abort()
  }
}
