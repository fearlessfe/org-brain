import type { OperationInput, ProjectAssistantBridge } from '@orca-cloud/project-assistant-contract'

export async function listWorkspaceProjects(
  bridge: ProjectAssistantBridge,
  input: OperationInput<'listProjects'>
) {
  const result = await bridge.listProjects({ ...input, includeRepositories: true })
  if (result.kind !== 'error' || result.error.code !== 'invalid-input') {
    return result
  }
  const legacy = await bridge.listProjects(input)
  if (input.includeCheckout && legacy.kind === 'error' && legacy.error.code === 'invalid-input') {
    const { includeCheckout: _, ...page } = input
    return bridge.listProjects(page)
  }
  return legacy
}
