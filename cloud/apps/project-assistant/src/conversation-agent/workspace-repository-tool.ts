import { createTool } from '@mastra/core/tools'
import { z } from 'zod'
import { providerToolSchema } from './provider-tool-schema.js'

const name = 'orca_add_workspace_repository'
const description =
  'Add a Git URL to the current project’s shared Repositories list when the user explicitly asks to add it. Copy the literal HTTPS or Git SSH address from their message, including git@host:path when supplied. No branch is needed. For a missing address, ask the user. Report added only on success and already-added as an existing entry. Code indexing is a separate request.'
const Input = z.object({ repositoryUrl: z.string().min(1).max(2048) }).strict()
export const WorkspaceRepositoryResult = z
  .object({
    kind: z.literal('workspace-repository'),
    status: z.enum([
      'added',
      'already-added',
      'owner-required',
      'repository-url-required',
      'limit-reached',
      'unavailable'
    ])
  })
  .strict()

export type WorkspaceRepositoryStatus = z.infer<typeof WorkspaceRepositoryResult>['status']

export function workspaceRepositoryToolCatalog(model: string) {
  return [
    {
      name,
      description,
      eager_input_streaming: true as const,
      input_schema: providerToolSchema(Input, model)
    }
  ]
}

export function createWorkspaceRepositoryTool(
  add: (url: string) => Promise<WorkspaceRepositoryStatus>,
  signal: AbortSignal
) {
  const executed: Array<{
    id: string
    name: string
    input: z.infer<typeof Input>
    receipt: z.infer<typeof WorkspaceRepositoryResult>
  }> = []
  return {
    executed,
    tools: {
      [name]: createTool({
        id: name,
        description,
        inputSchema: Input,
        outputSchema: WorkspaceRepositoryResult,
        execute: async (input, context) => {
          const id = context.agent?.toolCallId
          if (!id || executed.some((call) => call.id === id))
            throw new Error('Invalid workspace repository tool call')
          signal.throwIfAborted()
          const status = await add(input.repositoryUrl).catch(() => 'unavailable' as const)
          const receipt = WorkspaceRepositoryResult.parse({ kind: 'workspace-repository', status })
          executed.push({ id, name, input, receipt })
          return receipt
        }
      })
    }
  }
}
