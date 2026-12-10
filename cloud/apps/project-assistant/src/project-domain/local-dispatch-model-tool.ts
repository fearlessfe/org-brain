import { createTool } from '@mastra/core/tools'
import {
  LocalDispatchToolInputSchema,
  LocalDispatchToolResultSchema,
  type LocalDispatchToolInput,
  type LocalDispatchToolResult,
  type LocalExecutionMode
} from '@orca-cloud/project-assistant-contract'
import { providerToolSchema } from '../conversation-agent/provider-tool-schema.js'

const INSPECT_ONLY_DESCRIPTION =
  'Propose an asynchronous read-only local repository inspection on the user’s bound Orca host. Only action="inspect" is permitted in inspect-only mode. Choose exactly one repositoryId from the project repository catalog. Never include arbitrary URLs or local filesystem paths. The turn finishes immediately after creating the dispatch card without blocking room chat, and the read-only summary defaults to requester-only visibility.'

const PROPOSE_MODIFY_DESCRIPTION =
  'Propose an asynchronous local repository inspection or modification on the user’s bound Orca host. Choose exactly one repositoryId from the project repository catalog. Use action="inspect" for read-only exploration; use action="modify" when proposing concrete code edits (which always enter awaiting-confirmation for explicit user approval in an isolated local Git worktree without auto-commit/push/PR). When the user asks to both diagnose unknown bugs and fix them, set action="inspect" with compoundModifyAfterInspect=true so a read-only diagnosis runs first and generates a follow-up modification proposal upon completion.'

export type LocalDispatchToolSession = {
  mode: LocalExecutionMode
  propose: (
    toolCallId: string,
    proposal: LocalDispatchToolInput,
    signal: AbortSignal
  ) => Promise<LocalDispatchToolResult>
}

export function localDispatchToolCatalog(model: string, mode: LocalExecutionMode = 'propose-modify') {
  return [
    {
      name: 'propose_local_dispatch',
      description: mode === 'inspect-only' ? INSPECT_ONLY_DESCRIPTION : PROPOSE_MODIFY_DESCRIPTION,
      eager_input_streaming: true as const,
      input_schema: providerToolSchema(LocalDispatchToolInputSchema, model)
    }
  ]
}

export function createLocalDispatchTool(session: LocalDispatchToolSession, signal: AbortSignal) {
  const description =
    session.mode === 'inspect-only' ? INSPECT_ONLY_DESCRIPTION : PROPOSE_MODIFY_DESCRIPTION
  const executed: Array<{
    id: string
    name: string
    input: unknown
    receipt: LocalDispatchToolResult
  }> = []
  return {
    mode: session.mode,
    executed,
    tools: {
      propose_local_dispatch: createTool({
        id: 'propose_local_dispatch',
        description,
        inputSchema: LocalDispatchToolInputSchema,
        outputSchema: LocalDispatchToolResultSchema,
        execute: async (input, context) => {
          const id = context.agent?.toolCallId
          if (!id || executed.some((call) => call.id === id)) {
            throw new Error('Invalid local dispatch proposal invocation')
          }
          signal.throwIfAborted()
          const receipt = LocalDispatchToolResultSchema.parse(
            await session.propose(id, input, signal)
          )
          executed.push({ id, name: 'propose_local_dispatch', input, receipt })
          return receipt
        }
      })
    }
  }
}
