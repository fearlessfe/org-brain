import { createTool } from '@mastra/core/tools'
import { z } from 'zod'
import { providerToolSchema } from '../conversation-agent/provider-tool-schema.js'
import type { codeGraphSession } from './code-graph-bindings.js'
import { CodeGraphId, Repository } from './code-graph-panel.js'
import { TencentReadResultSchema } from './read-tools.js'

const Empty = z.object({}).strict()
const Explore = z.object({ graphId: CodeGraphId, query: z.string().min(1).max(1024) }).strict()
const definitions = {
  orca_connect_repository: {
    schema: Repository,
    description:
      'When the user asks to index a repository for code search, queue it for this workspace agent in Tencent Memory Hub. Use the requested Git URL and branch. Use HTTPS without credentials or ssh://git@host/group/repo.git for SSH. The service indexes and assigns it in the background. Report queued/indexing as pending. Retry this tool after correcting a failed connection.'
  },
  orca_list_repositories: {
    schema: Empty,
    description:
      'Check repository connection progress and list the code graphs currently assigned to this workspace agent, including graphs assigned in Memory Hub. Use their IDs internally for code questions.'
  },
  orca_explore_repository: {
    schema: Explore,
    description:
      'Find source definitions and callers in an assigned repository by symbol or file. Use the graphId from orca_list_repositories and cite the returned code locations.'
  },
  orca_repository_public_key: {
    schema: Empty,
    description:
      'Get the Memory Hub SSH public key for the workspace owner to grant read-only deploy access to a private Git repository. After access is granted, connect its SSH URL. Never ask for a private key, password or token in chat.'
  }
} as const

export function codeGraphToolCatalog(model: string) {
  return Object.entries(definitions).map(([name, tool]) => ({
    name,
    description: tool.description,
    eager_input_streaming: true as const,
    input_schema: providerToolSchema(tool.schema, model)
  }))
}

export function createCodeGraphTools(
  session: ReturnType<typeof codeGraphSession>,
  signal: AbortSignal
) {
  const executed: Array<{
    id: string
    name: string
    input: unknown
    receipt: z.infer<typeof TencentReadResultSchema>
  }> = []
  function tool<S extends z.AnyZodObject>(
    name: keyof typeof definitions,
    schema: S,
    run: (input: z.infer<S>) => Promise<unknown>
  ) {
    return createTool({
      id: name,
      description: definitions[name].description,
      inputSchema: schema,
      outputSchema: TencentReadResultSchema,
      execute: async (input, context) => {
        const id = context.agent?.toolCallId
        if (!id || executed.some((call) => call.id === id))
          throw new Error('Invalid repository tool call')
        signal.throwIfAborted()
        let data: unknown
        try {
          data = await run(schema.parse(input))
        } catch {
          signal.throwIfAborted()
          data = { status: 'unavailable' }
        }
        const receipt = TencentReadResultSchema.parse({ kind: 'tencent-memory', data })
        executed.push({ id, name, input, receipt })
        return receipt
      }
    })
  }
  return {
    executed,
    tools: {
      orca_connect_repository: tool('orca_connect_repository', Repository, session.bind),
      orca_list_repositories: tool('orca_list_repositories', Empty, session.list),
      orca_explore_repository: tool('orca_explore_repository', Explore, (input) =>
        session.explore(input.graphId, input.query)
      ),
      orca_repository_public_key: tool('orca_repository_public_key', Empty, session.publicKey)
    }
  }
}
