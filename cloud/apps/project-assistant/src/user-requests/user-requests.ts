import {
  AskUserDetailsSchema,
  AskUserResultSchema,
  UserRequestOperationSchemas,
  type Identity,
  type OperationInput,
  type AskUserAnswer
} from '@orca-cloud/project-assistant-contract'
import { domainResult, fail, parseCommand } from '../project-domain/domain-error.js'
import type { GenerationClaim } from '../ports/generation.js'
import type { UserRequestStore } from './request-store.js'

export function createUserRequests(options: {
  store: UserRequestStore
  serverName: string
  credentials: boolean
  credentialUse: boolean
}) {
  const { store } = options
  return {
    getUserRequestCapability: (_input: {
      identity: Identity
      input: OperationInput<'getUserRequestCapability'>
    }) =>
      domainResult(async () => {
        return {
          protocol: 'orca-user-requests-v1' as const,
          questions: true,
          credentials: options.credentials,
          credentialUse: options.credentialUse,
          serverName: options.serverName
        }
      }),
    getUserRequest: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'getUserRequest'>
    }) =>
      domainResult(() =>
        store.transaction(async (client) => {
          const address = parseCommand(UserRequestOperationSchemas.getUserRequest.input, input)
          const value = await store.row(client, identity, address)
          return { request: value && !value.expired ? value.request : null }
        })
      ),
    answerUserRequest: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'answerUserRequest'>
    }) =>
      domainResult(() =>
        store.transaction(async (client) => {
          const command = parseCommand(UserRequestOperationSchemas.answerUserRequest.input, input)
          const value = await store.row(client, identity, command, command.id)
          if (!value || value.request.kind !== 'question') fail('not-found')
          if (value.state === 'resolved') return AskUserResultSchema.parse(value.receipt)
          if (value.expired)
            return AskUserResultSchema.parse(
              await store.resolve(client, value.id, { kind: 'answer', status: 'expired' })
            )
          if (value.state !== 'pending') fail('attempt-conflict')
          if (command.response.kind === 'cancel')
            return AskUserResultSchema.parse(
              await store.resolve(client, value.id, { kind: 'answer', status: 'cancelled' })
            )
          const answers: AskUserAnswer[] = command.response.answers
          if (
            answers.length !== value.request.questions.length ||
            new Set(answers.map((answer) => answer.questionId)).size !== answers.length
          )
            fail('invalid-input')
          for (const question of value.request.questions) {
            const answer = answers.find((answer) => answer.questionId === question.id)
            if (
              !answer ||
              (!answer.text && !answer.selectedOptions.length) ||
              (!question.multiple && answer.selectedOptions.length > 1) ||
              new Set(answer.selectedOptions).size !== answer.selectedOptions.length ||
              answer.selectedOptions.some(
                (label) => !question.options.some((option) => option.label === label)
              )
            )
              fail('invalid-input')
          }
          return AskUserResultSchema.parse(
            await store.resolve(client, value.id, { kind: 'answer', status: 'answered', answers })
          )
        })
      ),
    forClaim(claim: GenerationClaim) {
      return async (input: unknown, signal: AbortSignal) => {
        const details = AskUserDetailsSchema.parse(input)
        const request = await store.create(claim, (fields) => ({
          ...fields,
          kind: 'question',
          questions: details.questions
        }))
        return request
          ? AskUserResultSchema.parse(await store.wait(claim, request, signal))
          : ({ kind: 'answer', status: 'busy' } as const)
      }
    }
  }
}
export type UserRequests = ReturnType<typeof createUserRequests>
