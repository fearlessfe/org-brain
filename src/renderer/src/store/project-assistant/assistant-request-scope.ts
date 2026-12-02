import { assistantErrorMessages } from './assistant-error-messages'
import type { OperationInput, Result } from '@orca-cloud/project-assistant-contract'
import type { AssistantRuntime } from './assistant-runtime'
import { isActiveTurn, safely } from './assistant-state'

export function createAssistantRequestScope(runtime: AssistantRuntime) {
  const cancelled = {
    kind: 'error',
    error: { code: 'cancelled', message: assistantErrorMessages.requestEnded, retryable: false }
  } as const
  function current(address: OperationInput<'getUserRequest'>, requireActive = true) {
    const state = runtime.get(),
      turn = state.turn?.turn
    return (
      state.session.kind === 'ready' &&
      state.session.value.kind === 'signed-in' &&
      turn?.requestedBy === state.session.value.subject &&
      turn.conversationId === state.conversationId &&
      turn.id === address.turnId &&
      turn.attempt.id === address.expectedAttemptId &&
      (!requireActive || isActiveTurn(turn))
    )
  }
  return async <T>(address: OperationInput<'getUserRequest'>, call: () => Promise<Result<T>>) => {
    if (!current(address)) {
      return cancelled
    }
    const valid = runtime.capture('conversation')
    const result = await safely(call)
    return valid() && current(address, false) ? result : cancelled
  }
}
