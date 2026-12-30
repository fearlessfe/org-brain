import type { OperationOutput } from '@orca-cloud/project-assistant-contract'
import type { ProjectAssistantStore } from './project-assistant-store'

export async function openWorkTarget(
  store: ProjectAssistantStore,
  { project, item }: OperationOutput<'resolveWorkTarget'>
) {
  const valid = store.captureWorkspacePage()
  const { conversationId } = item.target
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
  if (!('currentVersion' in item)) {
    if (store.getState().conversationId !== conversationId) {
      throw new Error('Room unavailable')
    }
    if ('dispatchId' in item.target) {
      const loaded = await store.readWorkDispatch({
        projectId: project.id,
        dispatchId: item.target.dispatchId
      })
      if (!valid()) {
        return
      }
      if (
        loaded.kind !== 'ok' ||
        loaded.value.dispatch.id !== item.target.dispatchId ||
        loaded.value.dispatch.projectId !== project.id ||
        loaded.value.dispatch.conversationId !== conversationId ||
        store.getState().conversationId !== conversationId
      ) {
        throw new Error('Dispatch unavailable')
      }
      store.showWorkspacePage('project')
      store.setActiveTab('chat')
      store.setWorkDispatch(loaded.value.dispatch)
    } else {
      await store.loadMessages()
      if (!valid()) {
        return
      }
      await store.restoreLatestTurn()
      if (!valid()) {
        return
      }
      const { turnId, attemptId, requestId } = item.target
      const pending = await store.userRequests.pending({ turnId, expectedAttemptId: attemptId })
      if (!valid()) {
        return
      }
      if (pending.kind !== 'ok' || pending.value.request?.id !== requestId) {
        throw new Error('Request unavailable')
      }
      store.showWorkspacePage('project')
      store.setActiveTab('chat')
    }
    return
  }
  const { planId, version } = item.target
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
    store.setOpenInspection({ planId, submission: item.target.submission })
  }
}
