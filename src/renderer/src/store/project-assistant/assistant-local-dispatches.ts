import {
  supportsLocalDispatch,
  RoomCliIntentSchema,
  type parseRoomCliRequest,
  type LocalDispatchRecord,
  type LocalExecutionGrant,
  type OperationInput
} from '@orca-cloud/project-assistant-contract'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { workspaceForDestination, type RoomTaskLocation } from './room-task-location'
import type { AssistantRuntime } from './assistant-runtime'
import { connectionError, type LocalExecutionComposerConfig } from './assistant-state'

export function resolveRoomIntent(
  request: NonNullable<ReturnType<typeof parseRoomCliRequest>>,
  state: ReturnType<AssistantRuntime['get']>,
  target?: RoomTaskLocation
) {
  const host = request.host ? null : selectEligibleV2Host(state).selectedHost
  if (target) {
    return RoomCliIntentSchema.safeParse({
      ...request,
      version: 2,
      hostId: target.hostId,
      ...workspaceForDestination(target.destination)
    })
  }
  const withoutRepository =
    state.selectedProject?.repositories?.length === 0 &&
    request.stages.every((stage) =>
      host?.capabilities?.temporaryWorkspaceAgents?.some((agent) => agent === stage.agent)
    )
  return RoomCliIntentSchema.safeParse({
    ...request,
    version: 2,
    ...(host && { hostId: host.id }),
    ...(withoutRepository &&
      workspaceForDestination({
        kind: host?.capabilities?.projectWorkspace ? 'project-folder' : 'temporary'
      }))
  })
}

export function resolveSubmitLocalExecutionGrant(
  input: OperationInput<'submitTurn'>,
  hasCli: boolean,
  state: ReturnType<AssistantRuntime['get']>
): LocalExecutionGrant | undefined {
  if (input.localExecutionGrant) {
    return {
      hostId: input.localExecutionGrant.hostId,
      preferredAgent: input.localExecutionGrant.preferredAgent ?? 'auto',
      mode: input.localExecutionGrant.mode ?? 'inspect-only',
      ...(input.localExecutionGrant.allowedRepositoryIds
        ? { allowedRepositoryIds: input.localExecutionGrant.allowedRepositoryIds }
        : {}),
      ...(input.localExecutionGrant.includeSharedRoomContext !== undefined
        ? { includeSharedRoomContext: input.localExecutionGrant.includeSharedRoomContext }
        : {})
    }
  }
  if (
    hasCli ||
    input.mode.kind !== 'chat' ||
    !state.localExecution.enabled ||
    state.capabilities?.kind !== 'ready' ||
    !supportsLocalDispatch(state.capabilities.value)
  ) {
    return undefined
  }
  const { selectedHost } = selectEligibleV2Host(state)
  const readyRepoIds = selectedHost?.capabilities?.readyRepositoryIds ?? []
  if (!selectedHost || readyRepoIds.length === 0) {
    return undefined
  }
  return {
    mode: state.localExecution.mode,
    hostId: selectedHost.id,
    preferredAgent: state.localExecution.preferredAgent,
    allowedRepositoryIds: readyRepoIds
  }
}

export function selectEligibleV2Host(state: ReturnType<AssistantRuntime['get']>) {
  const signedIn = state.session.kind === 'ready' && state.session.value.kind === 'signed-in'
  if (!signedIn || state.executionHosts.kind !== 'ready') {
    return { v2Hosts: [], legacyCliOnly: false, selectedHost: null }
  }
  const myActiveHosts = state.executionHosts.value.hosts
  const v2Hosts = myActiveHosts.filter((host) => host.capabilities?.dispatchProtocolV2 === true)
  const legacyCliOnly =
    v2Hosts.length === 0 &&
    myActiveHosts.some((host) => host.capabilities?.dispatchProtocolV2 === false)
  const explicit = state.localExecution.hostId
    ? v2Hosts.find((host) => host.id === state.localExecution.hostId)
    : null
  const withReadyRepos = v2Hosts.find(
    (host) => (host.capabilities?.readyRepositoryIds?.length ?? 0) > 0
  )
  const withTemporaryAgents = v2Hosts.find(
    (host) => host.capabilities?.temporaryWorkspaceAgents?.length
  )
  const selectedHost = explicit ?? withReadyRepos ?? withTemporaryAgents ?? v2Hosts[0] ?? null
  return { v2Hosts, legacyCliOnly, selectedHost }
}

export function createAssistantLocalDispatches(runtime: AssistantRuntime) {
  const { bridge, get, set, read, mutate } = runtime

  function upsertDispatchInState(record: LocalDispatchRecord): void {
    const current = get().localDispatches
    if (current.kind !== 'ready') {
      set({
        localDispatches: {
          kind: 'ready',
          value: {
            projectId: record.projectId,
            conversationId: record.conversationId,
            items: [record]
          }
        }
      })
      return
    }
    const items = current.value.items.some((item) => item.id === record.id)
      ? current.value.items.map((item) => (item.id === record.id ? record : item))
      : [...current.value.items, record]
    set({
      localDispatches: {
        kind: 'ready',
        value: { ...current.value, items }
      }
    })
  }

  const loadLocalDispatches = () => {
    const { projectId, conversationId, capabilities } = get()
    if (!projectId || !conversationId) {
      return Promise.resolve()
    }
    if (capabilities?.kind === 'ready' && !supportsLocalDispatch(capabilities.value)) {
      set({
        localDispatches: {
          kind: 'ready',
          value: { projectId, conversationId, items: [] }
        }
      })
      return Promise.resolve()
    }
    if (typeof bridge.listConversationLocalDispatches !== 'function') {
      return Promise.resolve()
    }
    return read(
      'localDispatches',
      () => bridge.listConversationLocalDispatches({ projectId, conversationId }),
      (result) => {
        if (result.kind === 'error' && result.error.code === 'unsupported-capability') {
          set({
            localDispatches: {
              kind: 'ready',
              value: { projectId, conversationId, items: [] }
            }
          })
          return
        }
        set({ localDispatches: result })
      },
      'conversation'
    )
  }

  const missingProjectError = {
    kind: 'error' as const,
    error: { ...connectionError, code: 'invalid-input' as const, retryable: false }
  }

  return {
    setWorkDispatch(dispatch: LocalDispatchRecord | null) {
      if (dispatch) {
        upsertDispatchInState(dispatch)
      }
      set({ workDispatch: dispatch?.id ?? null })
    },
    loadLocalDispatches,
    setLocalExecution(patch: Partial<LocalExecutionComposerConfig>) {
      const prev = get().localExecution
      const nextMode = patch.mode ?? prev.mode
      const nextAgent =
        nextMode === 'inspect-only' &&
        ((patch.preferredAgent ?? prev.preferredAgent) === 'kimi' ||
          (patch.preferredAgent ?? prev.preferredAgent) === 'pi')
          ? 'auto'
          : (patch.preferredAgent ?? prev.preferredAgent)
      set({
        localExecution: {
          ...prev,
          ...patch,
          mode: nextMode,
          preferredAgent: nextAgent
        }
      })
    },
    confirmLocalDispatch: (dispatchId: string, expectedProposalHash: string) =>
      mutate(
        'confirm-local-dispatch',
        async () => {
          const projectId = get().projectId
          if (!projectId) {
            return missingProjectError
          }
          return await bridge.confirmLocalDispatch({
            projectId,
            dispatchId,
            expectedProposalHash,
            requestId: createBrowserUuid()
          })
        },
        ({ dispatch }) => {
          upsertDispatchInState(dispatch)
        },
        'conversation'
      ),
    cancelLocalDispatch: (dispatchId: string) =>
      mutate(
        'cancel-local-dispatch',
        async () => {
          const projectId = get().projectId
          if (!projectId) {
            return missingProjectError
          }
          return await bridge.cancelLocalDispatch({
            projectId,
            dispatchId,
            requestId: createBrowserUuid()
          })
        },
        ({ dispatch }) => {
          upsertDispatchInState(dispatch)
        },
        'conversation'
      ),
    retryLocalDispatch: (dispatchId: string) =>
      mutate(
        'retry-local-dispatch',
        async () => {
          const projectId = get().projectId
          if (!projectId) {
            return missingProjectError
          }
          return await bridge.retryLocalDispatch({
            projectId,
            dispatchId,
            requestId: createBrowserUuid()
          })
        },
        ({ dispatch }) => {
          upsertDispatchInState(dispatch)
        },
        'conversation'
      ),
    shareLocalDispatchResult: (dispatchId: string, expectedResultDigest: string) =>
      mutate(
        'share-local-dispatch',
        async () => {
          const projectId = get().projectId
          if (!projectId) {
            return missingProjectError
          }
          return await bridge.shareLocalDispatchResult({
            projectId,
            dispatchId,
            expectedResultDigest,
            requestId: createBrowserUuid()
          })
        },
        ({ dispatch }) => {
          upsertDispatchInState(dispatch)
        },
        'conversation'
      ),
    proposeFollowUpModifyDispatch: (
      inspectDispatchId: string,
      options?: { taskTitle?: string; taskPrompt?: string }
    ) =>
      mutate(
        'propose-follow-up-dispatch',
        async () => {
          const projectId = get().projectId
          if (!projectId) {
            return missingProjectError
          }
          return await bridge.proposeFollowUpModifyDispatch({
            projectId,
            inspectDispatchId,
            ...(options?.taskTitle ? { taskTitle: options.taskTitle } : {}),
            ...(options?.taskPrompt ? { taskPrompt: options.taskPrompt } : {}),
            requestId: createBrowserUuid()
          })
        },
        ({ dispatch }) => {
          upsertDispatchInState(dispatch)
          void loadLocalDispatches()
        },
        'conversation'
      )
  }
}
