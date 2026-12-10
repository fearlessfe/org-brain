import { OperationSchemas } from '@orca-cloud/project-assistant-contract'
import { parseInput } from './client-protocol'
import type { ProjectAssistantClient } from './project-assistant-client'

export function localDispatchIpcOperations(
  client: ProjectAssistantClient
): Record<string, (raw: unknown) => Promise<unknown>> {
  const s = OperationSchemas
  return {
    listProjectRepositories: (raw) =>
      client.bridge.listProjectRepositories(parseInput(s.listProjectRepositories.input, raw)),
    updateProjectRepositoryItems: (raw) =>
      client.bridge.updateProjectRepositoryItems(
        parseInput(s.updateProjectRepositoryItems.input, raw)
      ),
    listConversationLocalDispatches: (raw) =>
      client.bridge.listConversationLocalDispatches(
        parseInput(s.listConversationLocalDispatches.input, raw)
      ),
    getLocalDispatch: (raw) =>
      client.bridge.getLocalDispatch(parseInput(s.getLocalDispatch.input, raw)),
    confirmLocalDispatch: (raw) =>
      client.bridge.confirmLocalDispatch(parseInput(s.confirmLocalDispatch.input, raw)),
    cancelLocalDispatch: (raw) =>
      client.bridge.cancelLocalDispatch(parseInput(s.cancelLocalDispatch.input, raw)),
    retryLocalDispatch: (raw) =>
      client.bridge.retryLocalDispatch(parseInput(s.retryLocalDispatch.input, raw)),
    shareLocalDispatchResult: (raw) =>
      client.bridge.shareLocalDispatchResult(parseInput(s.shareLocalDispatchResult.input, raw)),
    proposeFollowUpModifyDispatch: (raw) =>
      client.bridge.proposeFollowUpModifyDispatch(
        parseInput(s.proposeFollowUpModifyDispatch.input, raw)
      )
  }
}
