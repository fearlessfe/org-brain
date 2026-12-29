import { assistantErrorMessages } from './assistant-error-messages'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import {
  isWorkspaceAgentConversation,
  parseRoomCliRequest,
  suggestRoomCliRequest,
  supportsMessageImages,
  supportsRoomCli,
  type ApiError,
  type OperationInput,
  type Turn
} from '@orca-cloud/project-assistant-contract'
import type { RoomTaskLocation } from './room-task-location'
import type { AssistantRuntime } from './assistant-runtime'
import type { AssistantCatalog } from './assistant-catalog'
import { resolveSubmitLocalExecutionGrant, resolveRoomIntent } from './assistant-local-dispatches'
import { isActiveTurn, safely } from './assistant-state'

const turnError = (code: ApiError['code'], message: string) =>
  ({ kind: 'error', error: { code, message, retryable: false } }) as const

export function createAssistantTurns(
  runtime: AssistantRuntime,
  catalog: AssistantCatalog,
  probeSecrets: () => Promise<void>
) {
  const { bridge, get, set } = runtime
  let watcher = 0
  let restoration = 0
  const refreshTurnResults = (errorCode?: ApiError['code']) => {
    void catalog.loadMessages()
    void catalog.loadLocalDispatches()
    void catalog.loadPlans()
    void catalog.loadProposals()
    void catalog.loadMemoryStatus()
    if (errorCode === 'host-revoked') {
      void catalog.loadExecutionHosts()
    } else if (errorCode === 'room-access-revoked') {
      void catalog.loadConversations()
    }
  }
  const watchTurn = async (turn: Turn, resume = false) => {
    const valid = runtime.capture('conversation')
    const ticket = ++watcher
    runtime.close('turn')
    const previous = get().turn
    const preserve =
      resume && previous?.turn.id === turn.id && previous.turn.attempt.id === turn.attempt.id
    const view = preserve
      ? { ...previous, turn, streamError: null }
      : { turn, text: '', sequence: 0, savedContextVersion: null, streamError: null }
    set({ turn: view })
    const state = turn.attempt.state
    if (state.kind === 'completed') {
      const messages = get().messages
      if (
        (previous?.turn.id === turn.id && isActiveTurn(previous.turn)) ||
        messages.kind !== 'ready' ||
        !messages.value.items.some((message) => message.id === state.messageId)
      ) {
        refreshTurnResults()
      }
      return
    }
    function streamFailed(error: ApiError) {
      const current = get().turn
      if (!current) {
        return
      }
      if (error.code === 'room-access-revoked') {
        return runtime.denyRoomAccess(error)
      }
      set({ turn: { ...current, streamError: error } })
      if (error.retryable && isActiveTurn(current.turn)) {
        void catalog.loadMessages()
      }
    }
    const result = await safely(() =>
      bridge.watchTurn(
        { turnId: turn.id, after: { turnId: turn.id, sequence: view.sequence } },
        (result) => {
          if (!valid() || ticket !== watcher) {
            return
          }
          const current = get().turn
          if (!current || current.turn.id !== turn.id) {
            return
          }
          if (result.kind === 'error') {
            streamFailed(result.error)
            return
          }
          const event = result.value
          if (event.turnId !== turn.id || event.sequence <= current.sequence) {
            return
          }
          if (event.attemptId !== current.turn.attempt.id) {
            set({ turn: { ...current, sequence: event.sequence } })
            return
          }
          if (event.event.kind === 'context-saved') {
            set({
              turn: {
                ...current,
                sequence: event.sequence,
                savedContextVersion: event.event.version
              }
            })
            void catalog.loadContext()
            return
          }
          const updated = {
            ...current.turn,
            attempt: { ...current.turn.attempt, state: event.event.state }
          }
          set({
            turn: {
              ...current,
              turn: updated,
              sequence: event.sequence,
              streamError: null,
              text: event.event.kind === 'checkpoint' ? event.event.text : current.text,
              parts: event.event.kind === 'checkpoint' ? event.event.parts : current.parts
            }
          })
          if (!isActiveTurn(updated)) {
            refreshTurnResults(
              updated.attempt.state.kind === 'failed' ? updated.attempt.state.error.code : undefined
            )
          }
        }
      )
    )
    if (!valid() || ticket !== watcher) {
      if (result.kind === 'ok') {
        result.value.unsubscribe()
      }
      return
    }
    if (result.kind === 'error') {
      streamFailed(result.error)
    } else {
      runtime.retain('turn', result.value.unsubscribe)
    }
  }
  const submit = (input: OperationInput<'submitTurn'>, target?: RoomTaskLocation) => {
    const state = get()
    const room =
      state.conversations.kind === 'ready'
        ? state.conversations.value.items.find((item) => item.id === input.conversationId)
        : undefined
    const cloudChat =
      input.mode.kind === 'chat' && room !== undefined && isWorkspaceAgentConversation(room)
    return runtime.mutate(
      'send',
      async () => {
        const valid = runtime.capture('conversation')
        if (input.mode.kind === 'chat') {
          await probeSecrets()
        }
        if (!valid()) {
          return turnError('cancelled', assistantErrorMessages.conversationChanged)
        }
        const request = input.mode.kind === 'chat' ? parseRoomCliRequest(input.text) : null
        // V1 infers execution from plain text on the server.
        const capabilities = get().capabilities
        const unsupportedFeature = turnError(
          'unsupported-capability',
          assistantErrorMessages.featureUnavailable
        )
        if (
          input.images?.length &&
          capabilities?.kind === 'ready' &&
          !supportsMessageImages(capabilities.value)
        ) {
          return unsupportedFeature
        }
        const mayInferCli =
          capabilities?.kind !== 'ready' ||
          (capabilities.value.model.kind === 'supported' &&
            capabilities.value.model.revision.endsWith(':room-cli-v1'))
        const ambiguousLegacyChat =
          input.mode.kind === 'chat' && mayInferCli && suggestRoomCliRequest(input.text)
        const cli = request ? resolveRoomIntent(request, get(), target) : null
        if (
          ambiguousLegacyChat ||
          (request &&
            (Boolean(input.images?.length) ||
              capabilities?.kind !== 'ready' ||
              !supportsRoomCli(capabilities.value)))
        ) {
          return unsupportedFeature
        }
        if (cli && !cli.success) {
          return turnError('invalid-input', assistantErrorMessages.invalidCliStages)
        }
        const capability = get().secretCapability
        const userCapability = get().userRequestCapability
        const enabled = cloudChat && capability?.kind === 'ready' && capability.value.input
        const localExecutionGrant = resolveSubmitLocalExecutionGrant(
          input,
          Boolean(cli?.success),
          get()
        )
        const result = await bridge.submitTurn({
          conversationId: input.conversationId,
          requestId: input.requestId,
          text: input.text,
          ...(input.images?.length ? { images: input.images } : {}),
          ...(cli?.success ? { roomCli: cli.data } : {}),
          ...(localExecutionGrant ? { localExecutionGrant } : {}),
          mode: input.mode,
          ...(enabled ? { secretInteractions: 1 } : {}),
          ...(input.mode.kind === 'chat' &&
          userCapability?.kind === 'ready' &&
          userCapability.value.questions
            ? { userInteractions: 1 }
            : {})
        })
        // The user may have left the room before the server acknowledged this send.
        if (result.kind === 'ok') {
          runtime.drafts.accepted(state, input.requestId)
        }
        return result
      },
      (turn) => {
        const watching = get().turn
        if (!watching || !isActiveTurn(watching.turn)) {
          void watchTurn(turn)
        }
        void catalog.loadMessages()
        void catalog.loadLocalDispatches()
      },
      'conversation'
    )
  }
  const reconnect = async () => {
    const current = get().turn
    if (!current) {
      return
    }
    await runtime.mutate(
      'reconnect',
      () => bridge.getTurn({ turnId: current.turn.id }),
      (turn) => void watchTurn(turn, true),
      'conversation'
    )
  }
  const restoreLatestTurn = async () => {
    const ticket = ++restoration
    const watching = watcher
    const valid = runtime.capture('conversation')
    const messages = get().messages
    if (
      messages.kind !== 'ready' ||
      (get().messageHistory === 'legacy' && messages.value.nextCursor !== null)
    ) {
      return
    }
    const turnId = messages.value.activeTurnId ?? messages.value.items.at(-1)?.turnId
    if (!turnId) {
      return
    }
    const result = await safely(() => bridge.getTurn({ turnId }))
    if (!valid() || ticket !== restoration || watcher !== watching || result.kind !== 'ok') {
      return
    }
    const current = get().turn
    if (
      !current ||
      current.turn.id !== result.value.id ||
      current.turn.attempt.id !== result.value.attempt.id ||
      (result.value.attempt.state.kind === 'completed' &&
        current.turn.attempt.state.kind !== 'completed')
    ) {
      await watchTurn(result.value, true)
    }
  }
  const command = (kind: 'cancel' | 'retry') => {
    const current = get().turn
    if (!current) {
      return Promise.resolve(false)
    }
    const input = {
      turnId: current.turn.id,
      expectedAttemptId: current.turn.attempt.id,
      requestId: createBrowserUuid()
    }
    return runtime.mutate(
      kind,
      () => (kind === 'cancel' ? bridge.cancelTurn(input) : bridge.retryTurn(input)),
      (turn) => void watchTurn(turn, kind === 'cancel'),
      'conversation'
    )
  }
  return {
    submit,
    reconnect,
    restoreLatestTurn,
    cancel: () => command('cancel'),
    retry: () => command('retry')
  }
}
