import { createAssistantRoomDrafts } from './assistant-room-drafts'
import type {
  ApiError,
  ProjectAssistantBridge,
  Result
} from '@orca-cloud/project-assistant-contract'
import {
  initialAssistantState,
  safely,
  type AssistantState,
  type Resource,
  type Session
} from './assistant-state'

export function createAssistantRuntime(bridge: ProjectAssistantBridge) {
  let state = initialAssistantState()
  let epoch = 0
  let alive = false
  let projectEpoch = 0
  let conversationEpoch = 0
  let activeMutation = 0
  const listeners = new Set<() => void>()
  const requests = new Map<string, number>()
  const subscriptions = new Map<string, () => void>()
  const get = () => state
  const drafts = createAssistantRoomDrafts(get)
  const set = (patch: Partial<AssistantState>) => {
    const changedRoom =
      patch.conversationId !== undefined && patch.conversationId !== state.conversationId
    state = { ...state, ...patch }
    if (changedRoom && state.localExecution.enabled) {
      state.localExecution = { ...state.localExecution, enabled: false }
    }
    listeners.forEach((listener) => listener())
  }
  const capture = (scope: 'session' | 'project' | 'conversation' = 'project') => {
    const started = epoch
    const projectStarted = projectEpoch
    const conversationStarted = conversationEpoch
    const { projectId, conversationId } = state
    return () =>
      alive &&
      started === epoch &&
      (scope === 'session' || (projectId === state.projectId && projectStarted === projectEpoch)) &&
      (scope !== 'conversation' ||
        (conversationId === state.conversationId && conversationStarted === conversationEpoch))
  }
  const close = (key: string) => {
    subscriptions.get(key)?.()
    subscriptions.delete(key)
  }
  const closeAll = () => {
    for (const key of subscriptions.keys()) {
      close(key)
    }
  }
  const denyRoomAccess = (error: ApiError) => {
    const { projectId, conversationId, localExecution } = state
    conversationEpoch++
    close('turn')
    drafts.remove((project, room) => project === projectId && room === conversationId)
    set({
      messages: { kind: 'error', error },
      turn: null,
      localDispatches: { kind: 'idle' },
      localSessionPane: null,
      localExecution: { ...localExecution, enabled: false }
    })
  }
  const leaveUnavailableProject = (error: ApiError) => {
    const { projectId, projects, session } = state
    projectEpoch++
    conversationEpoch++
    close('project')
    close('turn')
    drafts.remove((id) => id === projectId)
    requests.set('projects', (requests.get('projects') ?? 0) + 1)
    set({
      ...initialAssistantState(),
      session,
      workCapabilities: state.workCapabilities,
      projects:
        projects.kind === 'ready'
          ? {
              kind: 'ready',
              value: {
                ...projects.value,
                items: projects.value.items.filter((item) => item.id !== projectId)
              }
            }
          : projects,
      actionError: error
    })
  }
  return {
    bridge,
    drafts,
    denyRoomAccess,
    get,
    set,
    capture,
    close,
    cancelRead(key: string) {
      requests.set(key, (requests.get(key) ?? 0) + 1)
    },
    invalidate(scope: 'project' | 'conversation') {
      if (scope === 'project') {
        projectEpoch++
      }
      conversationEpoch++
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    activate() {
      alive = true
    },
    dispose() {
      alive = false
      epoch++
      activeMutation++
      closeAll()
      requests.clear()
      if (state.pending !== null) {
        state = { ...state, pending: null }
      }
    },
    reset(session: Session) {
      epoch++
      activeMutation++
      close('project')
      close('turn')
      requests.clear()
      state = { ...initialAssistantState(), session: { kind: 'ready', value: session } }
      drafts.remove(() => true)
      listeners.forEach((listener) => listener())
    },
    retain(key: string, unsubscribe: () => void) {
      close(key)
      subscriptions.set(key, unsubscribe)
    },
    async read<T>(
      key: keyof AssistantState,
      request: () => Promise<Result<T>>,
      commit: (resource: Resource<T>) => void,
      scope: 'session' | 'project' | 'conversation' = 'project'
    ) {
      const valid = capture(scope)
      const sequence = (requests.get(key) ?? 0) + 1
      requests.set(key, sequence)
      const previous = state[key]
      if (
        !previous ||
        typeof previous !== 'object' ||
        !('kind' in previous) ||
        previous.kind !== 'ready'
      ) {
        commit({ kind: 'loading' })
      }
      const result = await safely(request)
      if (!valid() || requests.get(key) !== sequence) {
        return
      }
      if (key === 'context' && result.kind === 'error' && result.error.code === 'not-found') {
        leaveUnavailableProject(result.error)
        return
      }
      commit(result.kind === 'ok' ? { kind: 'ready', value: result.value } : result)
      const { projects, projectId, conversations } = state
      if (key === 'projects' && projects.kind === 'ready' && !projects.value.nextCursor) {
        const visible = new Set(projects.value.items.map((item) => item.id))
        drafts.remove((id) => !visible.has(id))
      }
      if (
        key === 'conversations' &&
        conversations.kind === 'ready' &&
        !conversations.value.nextCursor
      ) {
        const visible = new Set(conversations.value.items.map((item) => item.id))
        drafts.remove((project, room) => project === projectId && !visible.has(room))
      }
    },
    async mutate<T>(
      key: string,
      request: () => Promise<Result<T>>,
      commit: (value: T) => void,
      scope: 'session' | 'project' | 'conversation' = 'project'
    ): Promise<boolean> {
      if (state.pending !== null) {
        return false
      }
      const valid = capture(scope)
      const mutationId = ++activeMutation
      set({ pending: key, actionError: null })
      const result = await safely(request)
      if (activeMutation === mutationId && state.pending === key) {
        set({ pending: null })
      }
      if (!valid()) {
        return false
      }
      if (result.kind === 'error') {
        if (scope === 'conversation' && result.error.code === 'room-access-revoked') {
          denyRoomAccess(result.error)
          return false
        }
        set({ actionError: result.error })
        return false
      }
      commit(result.value)
      return true
    }
  }
}
export type AssistantRuntime = ReturnType<typeof createAssistantRuntime>
