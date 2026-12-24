import type {
  OperationInput,
  OperationOutput,
  QuestionRequest,
  Result
} from '@orca-cloud/project-assistant-contract'
import type { AssistantRuntime } from './assistant-runtime'
import { createAssistantRequestScope } from './assistant-request-scope'

export function createAssistantUserRequests(runtime: AssistantRuntime) {
  const { bridge, set } = runtime
  const request = createAssistantRequestScope(runtime)
  return {
    officeConnector: bridge.officeConnector,
    personalConnector: bridge.personalConnector,
    probe() {
      if (typeof bridge.getUserRequestCapability !== 'function') {
        return Promise.resolve()
      }
      return runtime.read(
        'userRequestCapability',
        () => bridge.getUserRequestCapability({}),
        (userRequestCapability) => set({ userRequestCapability }),
        'session'
      )
    },
    pending(
      input: OperationInput<'getUserRequest'>
    ): Promise<Result<OperationOutput<'getUserRequest'>>> {
      return request(input, () => bridge.getUserRequest(input))
    },
    answer(input: QuestionRequest, response: OperationInput<'answerUserRequest'>['response']) {
      const target = { id: input.id, turnId: input.turnId, expectedAttemptId: input.attemptId }
      return request(target, () => bridge.answerUserRequest({ ...target, response }))
    }
  }
}
