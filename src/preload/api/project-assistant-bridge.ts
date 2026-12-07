import {
  ApiErrorSchema,
  GetCapabilitiesSchema,
  AuthOperationSchemas,
  OperationSchemas,
  SessionSchema,
  TurnEventSchema,
  ProjectChangeSchema,
  WatchTurnSchema,
  WatchProjectSchema,
  type ProjectAssistantBridge,
  type Result
} from '@orca-cloud/project-assistant-contract'
import {
  PROJECT_ASSISTANT_IPC,
  SubscriptionIdSchema,
  SubscriptionEventSchema,
  isTerminalTurnEvent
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
  function watch<I, T>(options: {
    channel: string
    input: Parser<I>
    output: Parser<T>
    matches(value: T, input: I): boolean
    terminal(value: T): boolean
  }) {
    return async (raw: unknown, listener: (value: Result<T>) => void) => {
      let input: I
      try {
        input = options.input.parse(raw)
      } catch {
        return invalidResponse
      }
      const subscriptionId = crypto.randomUUID()
      let active = true
      function receive(_event: unknown, rawEvent: unknown) {
        const envelope = SubscriptionEventSchema.safeParse(rawEvent)
        if (!active || !envelope.success || envelope.data.subscriptionId !== subscriptionId) {
          return
        }
        let result = parseResult(envelope.data.result, options.output)
        if (result.kind === 'ok' && !options.matches(result.value, input)) {
          result = invalidResponse
        }
        if (result.kind === 'error' || options.terminal(result.value)) {
          unsubscribe()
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
        const response: unknown = await ipc.invoke(options.channel, { subscriptionId, input })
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
    }
  }
  return {
    getCapabilities: operation('getCapabilities', GetCapabilitiesSchema),
    getSession: operation('getSession', AuthOperationSchemas.getSession),
    getUserRequestCapability: operation(
      'getUserRequestCapability',
      OperationSchemas.getUserRequestCapability
    ),
    getUserRequest: operation('getUserRequest', OperationSchemas.getUserRequest),
    answerUserRequest: operation('answerUserRequest', OperationSchemas.answerUserRequest),
    getSecretCapability: operation('getSecretCapability', OperationSchemas.getSecretCapability),
    getSecretRequest: operation('getSecretRequest', OperationSchemas.getSecretRequest),
    submitSecret: operation('submitSecret', OperationSchemas.submitSecret),
    resolveSecretRequest: operation('resolveSecretRequest', OperationSchemas.resolveSecretRequest),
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
    getMessage: operation('getMessage', OperationSchemas.getMessage),
    getMessageImage: operation('getMessageImage', OperationSchemas.getMessageImage),
    getTurnSnapshot: operation('getTurnSnapshot', OperationSchemas.getTurnSnapshot),
    submitTurn: operation('submitTurn', OperationSchemas.submitTurn),
    getTurn: operation('getTurn', OperationSchemas.getTurn),
    retryTurn: operation('retryTurn', OperationSchemas.retryTurn),
    cancelTurn: operation('cancelTurn', OperationSchemas.cancelTurn),
    getContext: operation('getContext', OperationSchemas.getContext),
    getMemoryStatus: operation('getMemoryStatus', OperationSchemas.getMemoryStatus),
    patchContext: operation('patchContext', OperationSchemas.patchContext),
    restoreContext: operation('restoreContext', OperationSchemas.restoreContext),
    listProposals: operation('listProposals', OperationSchemas.listProposals),
    resolveProposal: operation('resolveProposal', OperationSchemas.resolveProposal),
    listPlans: operation('listPlans', OperationSchemas.listPlans),
    listPlanVersions: operation('listPlanVersions', OperationSchemas.listPlanVersions),
    connectExecutionAgent: operation(
      'connectExecutionAgent',
      OperationSchemas.connectExecutionAgent
    ),
    shareProjectRoom: operation('shareProjectRoom', OperationSchemas.shareProjectRoom),
    getContributionReview: operation(
      'getContributionReview',
      OperationSchemas.getContributionReview
    ),
    updateContributionReview: operation(
      'updateContributionReview',
      OperationSchemas.updateContributionReview
    ),
    listContributionHistory: operation(
      'listContributionHistory',
      OperationSchemas.listContributionHistory
    ),
    pairExecutionHost: operation('pairExecutionHost', OperationSchemas.pairExecutionHost),
    revokeExecutionHost: operation('revokeExecutionHost', OperationSchemas.revokeExecutionHost),
    listExecutionHosts: operation('listExecutionHosts', OperationSchemas.listExecutionHosts),
    dispatchPlanExecution: operation(
      'dispatchPlanExecution',
      OperationSchemas.dispatchPlanExecution
    ),
    setPlanCheckout: operation('setPlanCheckout', OperationSchemas.setPlanCheckout),
    getPlanExecution: operation('getPlanExecution', OperationSchemas.getPlanExecution),
    getPlanWork: operation('getPlanWork', OperationSchemas.getPlanWork),
    updatePlanWork: operation('updatePlanWork', OperationSchemas.updatePlanWork),
    getPlanVersion: operation('getPlanVersion', OperationSchemas.getPlanVersion),
    getSnapshot: operation('getSnapshot', OperationSchemas.getSnapshot),
    watchTurn: watch({
      channel: channels.watchTurn,
      input: WatchTurnSchema,
      output: TurnEventSchema,
      matches: (value, input) => value.turnId === input.turnId,
      terminal: isTerminalTurnEvent
    }),
    watchProject: watch({
      channel: channels.watchProject,
      input: WatchProjectSchema,
      output: ProjectChangeSchema,
      matches: (value, input) => value.projectId === input.projectId,
      terminal: () => false
    }),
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
