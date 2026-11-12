import { randomUUID } from 'node:crypto'
import {
  ApiErrorSchema,
  AuthOperationSchemas,
  OperationSchemas,
  SessionSchema,
  TurnEventSchema,
  WatchTurnSchema,
  WatchProjectSchema,
  type ProjectAssistantBridge,
  type Result
} from '@orca-cloud/project-assistant-contract'
import {
  PROJECT_ASSISTANT_IPC,
  SubscriptionIdSchema,
  TurnSubscriptionEventSchema
} from '../../shared/project-assistant-ipc'

type Parser<T> = { parse(value: unknown): T }
const invalidResponse = {
  kind: 'error',
  error: {
    code: 'service-unavailable',
    message: 'Invalid project assistant response',
    retryable: false
  }
} as const
function parseResult<T>(value: unknown, schema: Parser<T>): Result<T> {
  if (typeof value !== 'object' || value === null || !('kind' in value)) {
    return invalidResponse
  }
  try {
    if (value.kind === 'ok' && 'value' in value) {
      return { kind: 'ok', value: schema.parse(value.value) }
    }
    if (value.kind === 'error' && 'error' in value) {
      return { kind: 'error', error: ApiErrorSchema.parse(value.error) }
    }
  } catch {
    return invalidResponse
  }
  return invalidResponse
}
export type ProjectAssistantPreloadTransport = {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  on(channel: string, listener: (event: unknown, raw: unknown) => void): unknown
  removeListener(channel: string, listener: (event: unknown, raw: unknown) => void): unknown
}
export function createProjectAssistantBridge(
  ipc: ProjectAssistantPreloadTransport
): ProjectAssistantBridge {
  const channels = PROJECT_ASSISTANT_IPC
  let generation = 0
  const subscriptions = new Set<() => void>()
  ipc.on(channels.session, (_event, raw) => {
    const session = SessionSchema.safeParse(raw)
    if (session.success && session.data.kind === 'signed-out') {
      generation++
      for (const unsubscribe of subscriptions) {
        unsubscribe()
      }
    }
  })
  function operation<T>(name: string, schema: { input: Parser<unknown>; output: Parser<T> }) {
    return async (raw: unknown): Promise<Result<T>> => {
      let input: unknown
      try {
        input = schema.input.parse(raw)
      } catch {
        return {
          kind: 'error',
          error: {
            code: 'invalid-input',
            message: 'Invalid project assistant input',
            retryable: false
          }
        }
      }
      const ticket = generation
      try {
        const result: unknown = await ipc.invoke(channels.invoke, name, input)
        if (Object.hasOwn(OperationSchemas, name) && generation !== ticket) {
          return {
            kind: 'error',
            error: { code: 'cancelled', message: 'Session changed', retryable: false }
          }
        }
        return parseResult(result, schema.output)
      } catch {
        return invalidResponse
      }
    }
  }
  return {
    getSession: operation('getSession', AuthOperationSchemas.getSession),
    signIn: operation('signIn', AuthOperationSchemas.signIn),
    signUp: operation('signUp', AuthOperationSchemas.signUp),
    signOut: operation('signOut', AuthOperationSchemas.signOut),
    requestPasswordReset: operation(
      'requestPasswordReset',
      AuthOperationSchemas.requestPasswordReset
    ),
    updatePassword: operation('updatePassword', AuthOperationSchemas.updatePassword),
    listProjects: operation('listProjects', OperationSchemas.listProjects),
    createProject: operation('createProject', OperationSchemas.createProject),
    updateProject: operation('updateProject', OperationSchemas.updateProject),
    listConversations: operation('listConversations', OperationSchemas.listConversations),
    createConversation: operation('createConversation', OperationSchemas.createConversation),
    listMessages: operation('listMessages', OperationSchemas.listMessages),
    submitTurn: operation('submitTurn', OperationSchemas.submitTurn),
    getTurn: operation('getTurn', OperationSchemas.getTurn),
    retryTurn: operation('retryTurn', OperationSchemas.retryTurn),
    cancelTurn: operation('cancelTurn', OperationSchemas.cancelTurn),
    getContext: operation('getContext', OperationSchemas.getContext),
    patchContext: operation('patchContext', OperationSchemas.patchContext),
    restoreContext: operation('restoreContext', OperationSchemas.restoreContext),
    listProposals: operation('listProposals', OperationSchemas.listProposals),
    resolveProposal: operation('resolveProposal', OperationSchemas.resolveProposal),
    listPlans: operation('listPlans', OperationSchemas.listPlans),
    listPlanVersions: operation('listPlanVersions', OperationSchemas.listPlanVersions),
    getPlanVersion: operation('getPlanVersion', OperationSchemas.getPlanVersion),
    getSnapshot: operation('getSnapshot', OperationSchemas.getSnapshot),
    async watchTurn(raw, listener) {
      let input: ReturnType<typeof WatchTurnSchema.parse>
      try {
        input = WatchTurnSchema.parse(raw)
      } catch {
        return invalidResponse
      }
      const subscriptionId = randomUUID()
      let active = true
      function receive(_event: unknown, rawEvent: unknown) {
        const envelope = TurnSubscriptionEventSchema.safeParse(rawEvent)
        if (!active || !envelope.success || envelope.data.subscriptionId !== subscriptionId) {
          return
        }
        const result = parseResult(envelope.data.result, TurnEventSchema)
        if (result.kind === 'ok' && result.value.turnId !== input.turnId) {
          listener(invalidResponse)
          return
        }
        listener(result)
      }
      function unsubscribe() {
        if (!active) {
          return
        }
        active = false
        subscriptions.delete(unsubscribe)
        ipc.removeListener(channels.event, receive)
        void ipc.invoke(channels.unwatch, subscriptionId).catch(() => undefined)
      }
      subscriptions.add(unsubscribe)
      ipc.on(channels.event, receive)
      try {
        const response: unknown = await ipc.invoke(channels.watchTurn, { subscriptionId, input })
        const result = parseResult(response, {
          parse(value) {
            if (
              typeof value !== 'object' ||
              value === null ||
              !('subscriptionId' in value) ||
              SubscriptionIdSchema.parse(value.subscriptionId) !== subscriptionId
            ) {
              throw new Error('Invalid subscription')
            }
            return { unsubscribe }
          }
        })
        if (result.kind === 'error') {
          unsubscribe()
        }
        return result
      } catch {
        unsubscribe()
        return invalidResponse
      }
    },
    async watchProject(raw) {
      try {
        WatchProjectSchema.parse(raw)
      } catch {
        return invalidResponse
      }
      return {
        kind: 'error',
        error: {
          code: 'unsupported-capability',
          message: 'Project notifications are not available',
          retryable: false
        }
      }
    },
    onSessionChanged(listener) {
      function receive(_event: unknown, raw: unknown) {
        const session = SessionSchema.safeParse(raw)
        if (session.success) {
          listener(session.data)
        }
      }
      ipc.on(channels.session, receive)
      void ipc.invoke(channels.subscribeSession).catch(() => undefined)
      return () => {
        ipc.removeListener(channels.session, receive)
      }
    }
  }
}
