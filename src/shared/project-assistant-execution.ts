import type {
  OperationInput,
  ProjectAssistantBridge,
  ProjectId,
  PlanId
} from '@orca-cloud/project-assistant-contract'
export async function listExecutionHosts(bridge: ProjectAssistantBridge, projectId: ProjectId) {
  let result = await bridge.listExecutionHosts({
    projectId,
    includeCapabilities: true,
    includeRework: true,
    includeProtocolCapabilities: true,
    includeParallel: true,
    includeTemporaryWorkspaceAgents: true,
    includeProjectWorkspace: true,
    includeVerification: true
  })
  if (result.kind === 'error' && result.error.code === 'invalid-input') {
    result = await bridge.listExecutionHosts({
      projectId,
      includeCapabilities: true,
      includeRework: true,
      includeProtocolCapabilities: true,
      includeParallel: true,
      includeTemporaryWorkspaceAgents: true,
      includeVerification: true
    })
  }
  if (result.kind === 'error' && result.error.code === 'invalid-input') {
    result = await bridge.listExecutionHosts({
      projectId,
      includeCapabilities: true,
      includeRework: true,
      includeProtocolCapabilities: true,
      includeParallel: true,
      includeVerification: true
    })
  }
  if (result.kind === 'error' && result.error.code === 'invalid-input') {
    result = await bridge.listExecutionHosts({
      projectId,
      includeCapabilities: true,
      includeRework: true,
      includeProtocolCapabilities: true,
      includeVerification: true
    })
  }
  if (result.kind === 'error' && result.error.code === 'invalid-input') {
    result = await bridge.listExecutionHosts({
      projectId,
      includeCapabilities: true,
      includeRework: true,
      includeProtocolCapabilities: true
    })
  }
  if (result.kind === 'error' && result.error.code === 'invalid-input') {
    result = await bridge.listExecutionHosts({
      projectId,
      includeCapabilities: true,
      includeRework: true
    })
  }
  if (result.kind === 'error' && result.error.code === 'invalid-input') {
    result = await bridge.listExecutionHosts({ projectId, includeCapabilities: true })
  }
  return result.kind === 'error' && result.error.code === 'invalid-input'
    ? bridge.listExecutionHosts({ projectId })
    : result
}

export async function getPlanExecution(bridge: ProjectAssistantBridge, planId: PlanId) {
  let result = await bridge.getPlanExecution({
    planId,
    includeCheckout: true,
    includeRevocation: true,
    includeParallel: true,
    includeVerification: true
  })
  if (result.kind === 'error' && result.error.code === 'invalid-input') {
    result = await bridge.getPlanExecution({
      planId,
      includeCheckout: true,
      includeRevocation: true,
      includeVerification: true
    })
  }
  if (result.kind === 'error' && result.error.code === 'invalid-input') {
    result = await bridge.getPlanExecution({
      planId,
      includeCheckout: true,
      includeRevocation: true
    })
  }
  if (result.kind === 'error' && result.error.code === 'invalid-input') {
    result = await bridge.getPlanExecution({ planId, includeCheckout: true })
  }
  if (result.kind === 'error' && result.error.code === 'invalid-input') {
    result = await bridge.getPlanExecution({ planId })
  }
  return result
}

export async function getPlanWorkWithDelivery(
  bridge: ProjectAssistantBridge,
  input: OperationInput<'getPlanWork'>
) {
  const withRepository = await bridge.getPlanWork({
    ...input,
    includeGitDelivery: true,
    includeDeliverySnapshot: true,
    includeDeliveryRepository: true
  })
  if (withRepository.kind !== 'error' || withRepository.error.code !== 'invalid-input') {
    return withRepository
  }
  const snapshot = await bridge.getPlanWork({
    ...input,
    includeGitDelivery: true,
    includeDeliverySnapshot: true
  })
  if (snapshot.kind !== 'error' || snapshot.error.code !== 'invalid-input') {
    return snapshot
  }
  const result = await bridge.getPlanWork({ ...input, includeGitDelivery: true })
  return result.kind === 'error' && result.error.code === 'invalid-input'
    ? bridge.getPlanWork(input)
    : result
}
