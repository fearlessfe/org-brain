import type { Conversation, ModelInput } from '@orca-cloud/project-assistant-contract'
import type { ModelPort } from '../ports/model.js'
import type { ModelConfiguration } from '../conversation-agent/model-configuration.js'
import { structuredResponse } from '../conversation-agent/structured-response.js'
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
    summarize: (request) =>
      structuredResponse({ ...options, ...request, schema: CheckpointContentSchema })
  }
}
