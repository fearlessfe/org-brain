import type {
  CloudSecretRequest,
  OperationInput,
  OperationOutput,
  Result
} from '@orca-cloud/project-assistant-contract'
import type { AssistantRuntime } from './assistant-runtime'
import { isActiveTurn, safely } from './assistant-state'

export type AssistantSecrets = {
  probe(): Promise<void>
  pending(
    input: OperationInput<'getSecretRequest'>
  ): Promise<Result<OperationOutput<'getSecretRequest'>>>
  submit(input: CloudSecretRequest, value: string): Promise<Result<OperationOutput<'submitSecret'>>>
  resolve(
    input: CloudSecretRequest,
    decision: 'approve' | 'cancel'
  ): Promise<Result<OperationOutput<'resolveSecretRequest'>>>
}

export function createAssistantSecrets(runtime: AssistantRuntime): AssistantSecrets {
  const { bridge, get, set } = runtime
  const cancelled = {
    kind: 'error',
    error: { code: 'cancelled', message: 'This credential request has ended.', retryable: false }
  } as const
  function current(address: OperationInput<'getSecretRequest'>, requireActive = true) {
    const state = get()
    const turn = state.turn?.turn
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
  async function request<T>(
    address: OperationInput<'getSecretRequest'>,
    call: () => Promise<Result<T>>
  ) {
    if (!current(address)) {
      return cancelled
    }
    const valid = runtime.capture('conversation')
    const result = await safely(call)
    return valid() && current(address, false) ? result : cancelled
  }
  const address = (value: CloudSecretRequest) => ({
    id: value.id,
    turnId: value.turnId,
    expectedAttemptId: value.attemptId
  })
  return {
    probe() {
      if (typeof bridge.getSecretCapability !== 'function') {
        return Promise.resolve()
      }
      return runtime.read(
        'secretCapability',
        () => bridge.getSecretCapability({}),
        (secretCapability) => set({ secretCapability }),
        'session'
      )
    },
    pending(input: OperationInput<'getSecretRequest'>) {
      return request(input, () => bridge.getSecretRequest(input))
    },
    submit(input: CloudSecretRequest, value: string) {
      const target = address(input)
      return request(target, () => bridge.submitSecret({ ...target, value }))
    },
    resolve(input: CloudSecretRequest, decision: 'approve' | 'cancel') {
      const target = address(input)
      return request(target, () => bridge.resolveSecretRequest({ ...target, decision }))
    }
  }
}
