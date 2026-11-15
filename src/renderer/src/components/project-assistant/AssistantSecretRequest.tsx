import { useEffect, useState } from 'react'
import {
  isWorkspaceAgentConversation,
  type CloudSecretRequest
} from '@orca-cloud/project-assistant-contract'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import { isActiveTurn } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantSecretDialog } from './AssistantSecretDialog'

type ShownRequest = { request: CloudSecretRequest; availability: 'ready' | 'ended' | 'unavailable' }

export function AssistantSecretRequest({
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
  if (
    !turn ||
    !isActiveTurn(turn) ||
    state.secretCapability?.kind !== 'ready' ||
    !state.secretCapability.value.input ||
    !room ||
    !isWorkspaceAgentConversation(room) ||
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
      turnId={turn.id}
      attemptId={turn.attempt.id}
    />
  )
}

function RequestPoller({
  store,
  turnId,
  attemptId
}: {
  store: ProjectAssistantStore
  turnId: CloudSecretRequest['turnId']
  attemptId: CloudSecretRequest['attemptId']
}) {
  const [shown, setShown] = useState<ShownRequest | null>(null)
  const [handledId, setHandledId] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      const result = await store.secrets.pending({ turnId, expectedAttemptId: attemptId })
      if (!active) {
        return
      }
      const request = result.kind === 'ok' ? result.value.request : null
      if (request && request.turnId === turnId && request.attemptId === attemptId) {
        setShown({ request, availability: 'ready' })
      } else {
        setShown((previous) =>
          previous
            ? {
                ...previous,
                availability: result.kind === 'ok' ? 'ended' : 'unavailable'
              }
            : null
        )
      }
      timer = setTimeout(() => void refresh(), 1500)
    }
    void refresh()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [store, turnId, attemptId])
  if (!shown || shown.request.id === handledId) {
    return null
  }
  return (
    <AssistantSecretDialog
      key={shown.request.id}
      request={shown.request}
      availability={shown.availability}
      actions={store.secrets}
      onClose={() => setHandledId(shown.request.id)}
    />
  )
}
