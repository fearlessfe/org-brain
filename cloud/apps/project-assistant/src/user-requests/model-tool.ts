import { createTool } from '@mastra/core/tools'
import {
  AskUserDetailsSchema,
  AskUserResultSchema,
  type AskUserResult
} from '@orca-cloud/project-assistant-contract'
import { providerToolSchema } from '../conversation-agent/provider-tool-schema.js'
import type { UserRequests } from './user-requests.js'

const description =
  'Ask the user for a decision or missing information and wait for their answer before continuing. Ask one to three concise questions, with optional choices; users may always type their own answer. Use multiple=true only when several choices may be selected. Never ask for passwords, tokens, API keys, private keys or other secrets here: use orca_request_secret, the secure credential form, instead. A cancelled or expired question is not an answer or approval.'
export function askUserToolCatalog(model: string) {
  return [
    {
      name: 'ask_user',
      description,
      eager_input_streaming: true as const,
      input_schema: providerToolSchema(AskUserDetailsSchema, model)
    }
  ]
}
export function createAskUserTool(
  session: ReturnType<UserRequests['forClaim']>,
  signal: AbortSignal
) {
  const executed: Array<{ id: string; name: string; input: unknown; receipt: AskUserResult }> = []
  return {
    executed,
    tools: {
      ask_user: createTool({
        id: 'ask_user',
        description,
        inputSchema: AskUserDetailsSchema,
        outputSchema: AskUserResultSchema,
        execute: async (input, context) => {
          const id = context.agent?.toolCallId
          if (!id || executed.some((call) => call.id === id))
            throw new Error('Invalid user question invocation')
          signal.throwIfAborted()
          const receipt = AskUserResultSchema.parse(await session(input, signal))
          executed.push({ id, name: 'ask_user', input, receipt })
          return receipt
        }
      })
    }
  }
}
