import { createTool } from '@mastra/core/tools'
import {
  canonicalCloneKey,
  deriveRepositoryName,
  GitRepositorySchema,
  SuggestWorkspaceRepositoriesToolInputSchema,
  SuggestWorkspaceRepositoriesToolResultSchema,
  WorkspaceRepositorySuggestionSchema,
  type SuggestWorkspaceRepositoriesToolInput,
  type SuggestWorkspaceRepositoriesToolResult,
  type WorkspaceRepositorySuggestion
} from '@orca-cloud/project-assistant-contract'
import { providerToolSchema } from '../conversation-agent/provider-tool-schema.js'

const DESCRIPTION = [
  'Suggest one or more Git repositories from the conversation or recalled project memory for the user to select and add to the current workspace.',
  'Pass all distinct candidate working repositories (such as frontend, backend, mobile, infra, monorepo, or working fork repositories) in one call so the user can choose any single repository or subset in the UI.',
  'Never include upstream, original, reference, example, comparison, or dependency repositories, or repositories the user said are not their working repository, unless the user explicitly asks to add them.',
  'Omit repositories already linked in the project repository catalog. Never include URLs with embedded credentials.'
].join(' ')

function normalizeRepositoryUrl(raw: string): string {
  return raw
    .trim()
    .replace(/^git@([\w.-]+):(.+)$/, 'ssh://git@$1/$2')
    .replace(/\/+$/, '')
}

export function normalizeRepositorySuggestions(
  input: SuggestWorkspaceRepositoriesToolInput
): WorkspaceRepositorySuggestion[] {
  const deduped = new Map<string, WorkspaceRepositorySuggestion>()
  for (const item of input.repositories) {
    const repositoryUrl = normalizeRepositoryUrl(item.repositoryUrl)
    if (!GitRepositorySchema.shape.repositoryUrl.safeParse(repositoryUrl).success) {
      continue
    }
    let cloneKey: string
    try {
      cloneKey = canonicalCloneKey(repositoryUrl)
    } catch {
      continue
    }
    if (deduped.has(cloneKey)) {
      continue
    }
    const defaultBranch = item.defaultBranch
      ? GitRepositorySchema.shape.branch.safeParse(item.defaultBranch.trim())
      : null
    const parsed = WorkspaceRepositorySuggestionSchema.safeParse({
      repositoryUrl,
      name: item.name?.trim() || deriveRepositoryName(repositoryUrl),
      ...(defaultBranch?.success ? { defaultBranch: defaultBranch.data } : {}),
      ...(item.roleHint ? { roleHint: item.roleHint } : {}),
      ...(item.reason?.trim() ? { reason: item.reason.trim() } : {})
    })
    if (parsed.success) {
      deduped.set(cloneKey, parsed.data)
    }
  }
  return [...deduped.values()]
}

export function suggestWorkspaceRepositoriesToolCatalog(model: string) {
  return [
    {
      name: 'suggest_workspace_repositories',
      description: DESCRIPTION,
      eager_input_streaming: true as const,
      input_schema: providerToolSchema(SuggestWorkspaceRepositoriesToolInputSchema, model)
    }
  ]
}

export function createSuggestWorkspaceRepositoriesTool(signal: AbortSignal) {
  const executed: Array<{
    id: string
    name: string
    input: unknown
    receipt: SuggestWorkspaceRepositoriesToolResult
  }> = []
  return {
    executed,
    tools: {
      suggest_workspace_repositories: createTool({
        id: 'suggest_workspace_repositories',
        description: DESCRIPTION,
        inputSchema: SuggestWorkspaceRepositoriesToolInputSchema,
        outputSchema: SuggestWorkspaceRepositoriesToolResultSchema,
        execute: async (input, context) => {
          const id = context.agent?.toolCallId
          if (!id || executed.some((call) => call.id === id)) {
            throw new Error('Invalid workspace repository suggestion invocation')
          }
          signal.throwIfAborted()
          const receipt = SuggestWorkspaceRepositoriesToolResultSchema.parse({
            kind: 'workspace-repository-suggestions',
            repositories: normalizeRepositorySuggestions(input)
          })
          executed.push({ id, name: 'suggest_workspace_repositories', input, receipt })
          return receipt
        }
      })
    }
  }
}
