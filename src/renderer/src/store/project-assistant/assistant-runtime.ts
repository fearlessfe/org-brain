import { translate } from '@/i18n/i18n'
import { createMessageImageCache } from './assistant-image-cache'
import { createAssistantRoomDrafts } from './assistant-room-drafts'
import type {
  ApiError,
  ConversationId,
  ProjectAssistantBridge,
  Result
} from '@orca-cloud/project-assistant-contract'
import {
  emptyRoomEvidence,
  initialAssistantState,
  safely,
  type AssistantState,
  type Resource,
  type Session
} from './assistant-state'

export function createAssistantRuntime(
  bridge: ProjectAssistantBridge,
  refreshEvidence: () => void
) {
  const imageCache = createMessageImageCache(bridge)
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
  const capture = (scope: 'session' | 'project' | 'conversation' | 'evidence' = 'project') => {
    const started = epoch
    const projectStarted = projectEpoch
    const conversationStarted = conversationEpoch
    const { projectId, conversationId, roomAccessRevision } = state
    return () =>
      alive &&
      started === epoch &&
      (scope === 'session' || (projectId === state.projectId && projectStarted === projectEpoch)) &&
      (scope !== 'evidence' || roomAccessRevision === state.roomAccessRevision) &&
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
  const cancelRead = (key: string) => {
    requests.set(key, (requests.get(key) ?? 0) + 1)
  }
  const denyRoomAccess = (error: ApiError, removed?: ReadonlySet<ConversationId> | 'recheck') => {
    const { projectId, conversationId, localExecution, conversations } = state
    const denied = (room: ConversationId) =>
      removed === 'recheck' || (removed ? removed.has(room) : room === conversationId)
    const active = conversationId && denied(conversationId)
    const evidence = emptyRoomEvidence()
    // Project-scoped reads may contain evidence from any room, even one that isn't selected.
    Object.keys(evidence).forEach(cancelRead)
    cancelRead('roomMembers')
    if (conversations.kind === 'ready') {
      cancelRead('conversations')
    }
    if (active) {
      conversationEpoch++
      close('turn')
    }
    imageCache.clear()
    // Project events omit the room ID. Discard drafts only after confirming which room was lost.
    if (removed !== 'recheck') {
      drafts.remove((project, room) => project === projectId && denied(room))
    }
    set({
      ...evidence,
      roomAccessRevision: state.roomAccessRevision + 1,
      workCount: null,
      workRisk: false,
      roomMembers:
        state.roomMembers.kind === 'ready' && !denied(state.roomMembers.value.conversationId)
          ? state.roomMembers
          : { kind: 'idle' },
      ...(conversations.kind === 'ready' && {
        conversations: {
          kind: 'ready',
          value: {
            ...conversations.value,
            items: conversations.value.items.filter((room) => !denied(room.id))
          }
        }
      }),
      ...(active && {
        messages: { kind: 'error', error },
        turn: null,
        localDispatches: { kind: 'idle' },
        localSessionPane: null,
        localExecution: { ...localExecution, enabled: false }
      })
    })
    refreshEvidence()
  }
  const reconcileRoomAccess = (rooms: AssistantState['conversations']) => {
    if (rooms.kind !== 'ready' || rooms.value.nextCursor) {
      return
    }
    const { conversations, projectId } = state
    const visible = new Set(rooms.value.items.map((item) => item.id))
    if (conversations.kind === 'ready') {
      const removed = new Set(
        conversations.value.items.map((item) => item.id).filter((id) => !visible.has(id))
      )
      if (removed.size) {
        denyRoomAccess(
          {
            code: 'room-access-revoked',
            message: translate(
              'projectAssistant.errorRoomAccessRevoked',
              'Your access to this room was revoked. Ask a workspace owner or maintainer to share it again.'
            ),
            retryable: false
          },
          removed
        )
      }
    }
    drafts.remove((project, room) => project === projectId && !visible.has(room))
  }
  const leaveUnavailableProject = (error: ApiError) => {
    const { projectId, projects, session } = state
    projectEpoch++
    conversationEpoch++
    close('project')
    close('turn')
    drafts.remove((id) => id === projectId)
    imageCache.clear()
    cancelRead('projects')
    set({
      ...initialAssistantState(),
      session,
      workCapabilities: state.workCapabilities,
      workRevision: state.workRevision,
      roomAccessRevision: state.roomAccessRevision + 1,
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
    reconcileRoomAccess,
    getMessageImage: imageCache.get,
    get,
    set,
    capture,
    close,
    cancelRead,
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
      imageCache.clear()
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
      if (
        result.kind === 'error' &&
        result.error.code === 'room-access-revoked' &&
        scope === 'conversation'
      ) {
        denyRoomAccess(result.error)
        return
      }
      commit(result.kind === 'ok' ? { kind: 'ready', value: result.value } : result)
      const { projects } = state
      if (key === 'projects' && projects.kind === 'ready' && !projects.value.nextCursor) {
        const visible = new Set(projects.value.items.map((item) => item.id))
        drafts.remove((id) => !visible.has(id))
      }
    },
    async mutate<T>(
      key: string,
      request: () => Promise<Result<T>>,
      commit: (value: T) => void,
      scope: 'session' | 'project' | 'conversation' | 'evidence' = 'project'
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
