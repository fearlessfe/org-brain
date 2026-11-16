import type {
  CloudSecretRequest,
  OperationInput,
  OperationOutput,
  Result
} from '@orca-cloud/project-assistant-contract'
import type { AssistantRuntime } from './assistant-runtime'
import { createAssistantRequestScope } from './assistant-request-scope'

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
  const { bridge, set } = runtime
  const request = createAssistantRequestScope(runtime)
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
