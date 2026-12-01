import type { ProjectChange } from '@orca-cloud/project-assistant-contract'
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
  loadExecutionHosts(): Promise<void>
  loadReviews(): Promise<void>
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
    const pending = new Set<ProjectChange['kind']>()
    let replaying = true
    let refreshing = false
    const current = () => valid() && ticket === projectWatcher
    const refresh = async () => {
      if (replaying || refreshing) {
        return
      }
      refreshing = true
      try {
        while (current() && pending.size) {
          const changes = new Set(pending)
          pending.clear()
          await Promise.all([
            changes.has('project') && refreshers.loadProjects(),
            changes.has('project') && refreshers.loadExecutionHosts(),
            changes.has('project') && refreshers.loadReviews(),
            changes.has('context') && refreshers.loadContext(),
            changes.has('proposal') && refreshers.loadProposals(),
            changes.has('plan') && refreshers.loadPlans(),
            changes.has('conversation') && refreshers.loadConversations(),
            changes.has('turn') && refreshers.loadMessages(),
            changes.has('turn') && refreshers.loadMemoryStatus()
          ])
        }
      } finally {
        refreshing = false
      }
    }
    const result = await safely(() =>
      bridge.watchProject({ projectId, after: 0 }, (event) => {
        if (!current()) {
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
        if (get().subscriptionError) {
          set({ subscriptionError: null })
        }
        pending.add(event.value.kind)
        void refresh()
      })
    )
    if (!current()) {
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
    replaying = false
    await refresh()
  }
}
