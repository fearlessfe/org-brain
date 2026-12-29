import type { OperationOutput } from '@orca-cloud/project-assistant-contract'
import type { ProjectAssistantStore } from './project-assistant-store'

export async function openWorkTarget(
  store: ProjectAssistantStore,
  { project, item }: OperationOutput<'resolveWorkTarget'>
) {
  const valid = store.captureWorkspacePage()
  const { planId, version, conversationId, submission } = item.target
  if (store.getState().selectedProject?.id !== project.id) {
    await store.selectProject(project.id, project)
  }
  if (!valid()) {
    return
  }
  if (store.getState().selectedProject?.id !== project.id) {
    throw new Error('Workspace unavailable')
  }
  if (store.getState().conversationId !== conversationId) {
    await store.selectConversation(conversationId)
  }
  if (!valid()) {
    return
  }
  const { messages, conversations } = store.getState()
  if (messages.kind === 'error') {
    throw new Error('Room unavailable')
  }
  if (
    conversations.kind !== 'ready' ||
    !conversations.value.items.some((room) => room.id === conversationId)
  ) {
    await store.loadConversations()
  }
  if (!valid()) {
    return
  }
  await Promise.all([store.loadPlanVersions(planId), store.loadPlanVersion(planId, version)])
  if (!valid()) {
    return
  }
  const state = store.getState()
  if (
    state.projectId !== project.id ||
    state.conversationId !== conversationId ||
    state.planVersion.kind !== 'ready' ||
    state.planVersion.value.planId !== planId ||
    state.planVersion.value.version !== version
  ) {
    throw new Error('Plan version unavailable')
  }
  store.showWorkspacePage('project')
  store.setActiveTab('plans')
  if (item.kind === 'inspect-submission') {
    store.setOpenInspection({ planId, submission })
  }
}
