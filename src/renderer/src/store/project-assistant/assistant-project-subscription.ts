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
  loadProjectMembers?: () => Promise<void>
  loadProjectInvitations?: () => Promise<void>
  loadRoomMembers?: () => Promise<void>
  loadLocalDispatches?: () => Promise<void>
}
export function createProjectSubscription(
  runtime: AssistantRuntime,
  refreshers: ProjectRefreshers
) {
  const { bridge, get, set } = runtime
  let projectWatcher = 0
  const cursors = new Map<string, number>()
  return async function watch(recover = true): Promise<void> {
    const projectId = get().projectId
    if (!projectId) {
      return
    }
    runtime.close('project')
    const ticket = ++projectWatcher
    const valid = runtime.capture()
    const { selectedProject, session } = get()
    const key =
      session.kind === 'ready' && session.value.kind === 'signed-in'
        ? `${session.value.subject}/${projectId}`
        : null
    let sequence = Math.max(
      selectedProject?.id === projectId ? (selectedProject.changeSequence ?? 0) : 0,
      key ? (cursors.get(key) ?? 0) : 0
    )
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
          const refreshedThrough = sequence
          if (changes.has('plan') || changes.has('project') || changes.has('conversation')) {
            set({ workRevision: get().workRevision + 1 })
          }
          await Promise.all([
            changes.has('project') && refreshers.loadProjects(),
            changes.has('project') && refreshers.loadExecutionHosts(),
            changes.has('project') && refreshers.loadReviews(),
            changes.has('project') && refreshers.loadProjectMembers?.(),
            changes.has('project') && refreshers.loadProjectInvitations?.(),
            changes.has('context') && refreshers.loadContext(),
            changes.has('proposal') && refreshers.loadProposals(),
            changes.has('plan') && refreshers.loadPlans(),
            changes.has('conversation') && refreshers.loadConversations(),
            changes.has('conversation') && refreshers.loadRoomMembers?.(),
            changes.has('conversation') && refreshers.loadLocalDispatches?.(),
            changes.has('turn') && refreshers.loadMessages(),
            changes.has('turn') && refreshers.loadLocalDispatches?.(),
            changes.has('turn') && refreshers.loadMemoryStatus()
          ])
          if (current() && key) {
            cursors.set(key, refreshedThrough)
          }
        }
      } finally {
        refreshing = false
      }
    }
    const reload = async () => {
      if (key) {
        cursors.delete(key)
      }
      set({ workRevision: get().workRevision + 1 })
      await refreshers.loadProjects()
      if (!current()) {
        return
      }
      await Promise.all([
        watch(false),
        refreshers.loadContext(),
        refreshers.loadConversations(),
        refreshers.loadProposals(),
        refreshers.loadPlans(),
        refreshers.loadMessages(),
        refreshers.loadMemoryStatus(),
        refreshers.loadExecutionHosts(),
        refreshers.loadReviews(),
        refreshers.loadProjectMembers?.(),
        refreshers.loadProjectInvitations?.(),
        refreshers.loadRoomMembers?.(),
        refreshers.loadLocalDispatches?.()
      ])
    }
    const result = await safely(() =>
      bridge.watchProject({ projectId, after: sequence }, (event) => {
        if (!current()) {
          return
        }
        if (event.kind === 'error') {
          set({ subscriptionError: event.error })
          if (recover && event.error.code === 'cursor-expired') {
            void reload()
          }
          if (event.error.code === 'not-found' || event.error.code === 'forbidden') {
            void refreshers.loadContext()
          }
          if (event.error.code === 'room-access-revoked') {
            runtime.denyRoomAccess(event.error, 'recheck')
            void refreshers.loadConversations()
            void refreshers.loadMessages()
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
      if (recover && result.error.code === 'cursor-expired') {
        return reload()
      }
      set({ subscriptionError: result.error })
    } else {
      set({ subscriptionError: null })
      runtime.retain('project', result.value.unsubscribe)
    }
    replaying = false
    await refresh()
  }
}
