import type { ChunkType } from '@mastra/core/stream'
import {
  AskUserDetailsSchema,
  AskUserResultSchema,
  LocalDispatchToolResultSchema,
  SuggestWorkspaceRepositoriesToolResultSchema,
  type ResponseActivity
} from '@orca-cloud/project-assistant-contract'

export function modelResponseActivity(chunk: ChunkType, step: number): ResponseActivity | null {
  if (chunk.type === 'reasoning-delta') {
    return { kind: 'reasoning', id: `${step}:${chunk.payload.id}`, text: chunk.payload.text }
  }
  if (chunk.type !== 'tool-call' && chunk.type !== 'tool-result' && chunk.type !== 'tool-error') {
    return null
  }
  const name = chunk.payload.toolName
  const question = name === 'ask_user' ? AskUserDetailsSchema.safeParse(chunk.payload.args) : null
  const answer =
    name === 'ask_user' && chunk.type === 'tool-result'
      ? AskUserResultSchema.safeParse(chunk.payload.result)
      : null
  const localDispatchResult =
    name === 'propose_local_dispatch' && chunk.type === 'tool-result'
      ? LocalDispatchToolResultSchema.safeParse(chunk.payload.result)
      : null
  const repositorySuggestionsResult =
    name === 'suggest_workspace_repositories' && chunk.type === 'tool-result'
      ? SuggestWorkspaceRepositoriesToolResultSchema.safeParse(chunk.payload.result)
      : null
  return {
    kind: 'tool',
    id: chunk.payload.toolCallId,
    name,
    ...(question?.success ? { question: question.data } : {}),
    ...(answer?.success ? { answer: answer.data } : {}),
    ...(localDispatchResult?.success
      ? { localDispatch: { dispatchId: localDispatchResult.data.dispatchId } }
      : {}),
    ...(repositorySuggestionsResult?.success &&
    repositorySuggestionsResult.data.repositories.length > 0
      ? { repositorySuggestions: repositorySuggestionsResult.data.repositories }
      : {}),
    category: /^(skill|use_skill)$/i.test(name)
      ? 'skill'
      : /^(agent|task|spawn_agent|subagent)$/i.test(name)
        ? 'subagent'
        : 'tool',
    state:
      chunk.type === 'tool-call' || (chunk.type === 'tool-result' && chunk.payload.preliminary)
        ? 'running'
        : chunk.type === 'tool-error' || (chunk.type === 'tool-result' && chunk.payload.isError)
          ? 'failed'
          : 'completed'
  }
}
