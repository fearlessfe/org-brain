import { OperationSchemas } from '@orca-cloud/project-assistant-contract'
import type { ProjectAssistantClient } from './project-assistant-client'
import { parseInput } from './client-protocol'

export function planWorkIpcOperations(
  client: ProjectAssistantClient
): Record<string, (raw: unknown) => Promise<unknown>> {
  return {
    getWorkCapabilities: (raw) =>
      client.bridge.getWorkCapabilities(
        parseInput(OperationSchemas.getWorkCapabilities.input, raw)
      ),
    listMyWork: (raw) =>
      client.bridge.listMyWork(parseInput(OperationSchemas.listMyWork.input, raw)),
    updateMyWork: (raw) =>
      client.bridge.updateMyWork(parseInput(OperationSchemas.updateMyWork.input, raw)),
    planReviewRequest: (raw) =>
      client.bridge.planReviewRequest(parseInput(OperationSchemas.planReviewRequest.input, raw)),
    resolveWorkTarget: (raw) =>
      client.bridge.resolveWorkTarget(parseInput(OperationSchemas.resolveWorkTarget.input, raw)),
    searchVisibleMemory: (raw) =>
      client.bridge.searchVisibleMemory(
        parseInput(OperationSchemas.searchVisibleMemory.input, raw)
      ),
    connectExecutionAgent: (raw) =>
      client.bridge.connectExecutionAgent(
        parseInput(OperationSchemas.connectExecutionAgent.input, raw)
      ),
    shareProjectRoom: (raw) =>
      client.bridge.shareProjectRoom(parseInput(OperationSchemas.shareProjectRoom.input, raw)),
    getContributionReview: (raw) =>
      client.bridge.getContributionReview(
        parseInput(OperationSchemas.getContributionReview.input, raw)
      ),
    updateContributionReview: (raw) =>
      client.bridge.updateContributionReview(
        parseInput(OperationSchemas.updateContributionReview.input, raw)
      ),
    listContributionHistory: (raw) =>
      client.bridge.listContributionHistory(
        parseInput(OperationSchemas.listContributionHistory.input, raw)
      ),
    pairExecutionHost: (raw) =>
      client.bridge.pairExecutionHost(parseInput(OperationSchemas.pairExecutionHost.input, raw)),
    revokeExecutionHost: (raw) =>
      client.bridge.revokeExecutionHost(
        parseInput(OperationSchemas.revokeExecutionHost.input, raw)
      ),
    listExecutionHosts: (raw) =>
      client.bridge.listExecutionHosts(parseInput(OperationSchemas.listExecutionHosts.input, raw)),
    dispatchPlanExecution: (raw) =>
      client.bridge.dispatchPlanExecution(
        parseInput(OperationSchemas.dispatchPlanExecution.input, raw)
      ),
    setPlanCheckout: (raw) =>
      client.bridge.setPlanCheckout(parseInput(OperationSchemas.setPlanCheckout.input, raw)),
    getPlanExecution: (raw) =>
      client.bridge.getPlanExecution(parseInput(OperationSchemas.getPlanExecution.input, raw)),
    createProjectDeliverable: (raw) =>
      client.bridge.createProjectDeliverable(
        parseInput(OperationSchemas.createProjectDeliverable.input, raw)
      ),
    createProjectDeliverableRevision: (raw) =>
      client.bridge.createProjectDeliverableRevision(
        parseInput(OperationSchemas.createProjectDeliverableRevision.input, raw)
      ),
    completeProjectDeliverableUpload: (raw) =>
      client.bridge.completeProjectDeliverableUpload(
        parseInput(OperationSchemas.completeProjectDeliverableUpload.input, raw)
      ),
    listProjectDeliverables: (raw) =>
      client.bridge.listProjectDeliverables(
        parseInput(OperationSchemas.listProjectDeliverables.input, raw)
      ),
    getProjectDeliverablePreview: (raw) =>
      client.bridge.getProjectDeliverablePreview(
        parseInput(OperationSchemas.getProjectDeliverablePreview.input, raw)
      ),
    getPlanWork: (raw) =>
      client.bridge.getPlanWork(parseInput(OperationSchemas.getPlanWork.input, raw)),
    updatePlanWork: (raw) =>
      client.bridge.updatePlanWork(parseInput(OperationSchemas.updatePlanWork.input, raw))
  }
}
