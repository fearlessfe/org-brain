import type { AssistantRuntime } from './assistant-runtime'
import { safely } from './assistant-state'

type ProjectRefreshers = {
  loadProjects(): Promise<void>
  loadContext(): Promise<void>
  loadProposals(): Promise<void>
  loadPlans(): Promise<void>
  loadConversations(): Promise<void>
  loadMessages(): Promise<void>
  loadMemoryStatus(): Promise<void>
}
export function createProjectSubscription(
  runtime: AssistantRuntime,
  refreshers: ProjectRefreshers
) {
  const { bridge, get, set } = runtime
  let projectWatcher = 0
  return async () => {
    const projectId = get().projectId
    if (!projectId) {
      return
    }
    runtime.close('project')
    const ticket = ++projectWatcher
    const valid = runtime.capture()
    let sequence = 0
    const result = await safely(() =>
      bridge.watchProject({ projectId, after: 0 }, (event) => {
        if (!valid() || ticket !== projectWatcher) {
          return
        }
        if (event.kind === 'error') {
          set({ subscriptionError: event.error })
          if (event.error.code === 'not-found') {
            void refreshers.loadContext()
          }
          return
        }
        if (event.value.projectId !== projectId || event.value.sequence <= sequence) {
          return
        }
        sequence = event.value.sequence
        set({ subscriptionError: null })
        if (event.value.kind === 'project') {
          void refreshers.loadProjects()
        }
        if (event.value.kind === 'context') {
          void refreshers.loadContext()
        }
        if (event.value.kind === 'proposal') {
          void refreshers.loadProposals()
        }
        if (event.value.kind === 'plan') {
          void refreshers.loadPlans()
        }
        if (event.value.kind === 'conversation') {
          void refreshers.loadConversations()
        }
        if (event.value.kind === 'turn') {
          void refreshers.loadMessages()
          void refreshers.loadMemoryStatus()
        }
      })
    )
    if (!valid() || ticket !== projectWatcher) {
      if (result.kind === 'ok') {
        result.value.unsubscribe()
      }
      return
    }
    if (result.kind === 'error') {
      set({ subscriptionError: result.error })
    } else {
      runtime.retain('project', result.value.unsubscribe)
    }
  }
}
