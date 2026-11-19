import { useEffect, useState } from 'react'
import {
  isWorkspaceAgentConversation,
  type UserRequest
} from '@orca-cloud/project-assistant-contract'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import { isActiveTurn } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantSecretDialog } from './AssistantSecretDialog'
import { AssistantQuestion } from './AssistantQuestion'

type ShownRequest = { request: UserRequest; availability: 'ready' | 'ended' | 'unavailable' }

export function AssistantUserRequest({
  store,
  state
}: {
  store: ProjectAssistantStore
  state: AssistantState
}) {
  const room =
    state.conversations.kind === 'ready'
      ? state.conversations.value.items.find((item) => item.id === state.conversationId)
      : undefined
  const turn = state.turn?.turn
  const generic =
    state.userRequestCapability?.kind === 'ready' && state.userRequestCapability.value.questions
  if (
    !turn ||
    !isActiveTurn(turn) ||
    (!generic &&
      (state.secretCapability?.kind !== 'ready' ||
        !state.secretCapability.value.input ||
        !room ||
        !isWorkspaceAgentConversation(room))) ||
    state.session.kind !== 'ready' ||
    state.session.value.kind !== 'signed-in' ||
    turn.requestedBy !== state.session.value.subject ||
    turn.conversationId !== state.conversationId
  ) {
    return null
  }
  return (
    <RequestPoller
      key={JSON.stringify([
        state.session.value.subject,
        state.conversationId,
        turn.id,
        turn.attempt.id
      ])}
      store={store}
      generic={generic}
      turnId={turn.id}
      attemptId={turn.attempt.id}
    />
  )
}

function RequestPoller({
  store,
  generic,
  turnId,
  attemptId
}: {
  store: ProjectAssistantStore
  generic: boolean
  turnId: UserRequest['turnId']
  attemptId: UserRequest['attemptId']
}) {
  const [shown, setShown] = useState<ShownRequest | null>(null)
  const [handledId, setHandledId] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      const result = await (generic
        ? store.userRequests.pending({ turnId, expectedAttemptId: attemptId })
        : store.secrets.pending({ turnId, expectedAttemptId: attemptId }))
      if (!active) {
        return
      }
      const ended =
        result.kind === 'error' &&
        (result.error.code === 'attempt-conflict' ||
          result.error.code === 'not-found' ||
          result.error.code === 'cancelled')
      const request = result.kind === 'ok' ? result.value.request : null
      if (request && request.turnId === turnId && request.attemptId === attemptId) {
        setShown({ request, availability: 'ready' })
      } else {
        setShown((previous) =>
          previous
            ? {
                ...previous,
                availability: result.kind === 'ok' || ended ? 'ended' : 'unavailable'
              }
            : null
        )
      }
      if (ended) {
        void store.reconnect()
        return
      }
      timer = setTimeout(() => void refresh(), 1500)
    }
    void refresh()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [store, generic, turnId, attemptId])
  if (!shown || shown.request.id === handledId) {
    return null
  }
  const request = shown.request
  return request.kind === 'question' ? (
    <AssistantQuestion
      key={request.id}
      request={request}
      availability={shown.availability}
      actions={store.userRequests}
      onClose={() => setHandledId(request.id)}
    />
  ) : (
    <AssistantSecretDialog
      key={request.id}
      request={request}
      availability={shown.availability}
      actions={store.secrets}
      onClose={() => setHandledId(request.id)}
    />
  )
}
