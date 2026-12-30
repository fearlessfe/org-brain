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
export { createProjectAssistantLocalSyncBridge } from './project-assistant-local-sync-bridge'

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
  const op = operation
  const s = OperationSchemas
  return {
    getCapabilities: op('getCapabilities', GetCapabilitiesSchema),
    getSession: op('getSession', AuthOperationSchemas.getSession),
    getUserRequestCapability: op('getUserRequestCapability', s.getUserRequestCapability),
    getUserRequest: op('getUserRequest', s.getUserRequest),
    answerUserRequest: op('answerUserRequest', s.answerUserRequest),
    officeConnector: op('officeConnector', s.officeConnector),
    personalConnector: op('personalConnector', s.personalConnector),
    getSecretCapability: op('getSecretCapability', s.getSecretCapability),
    getSecretRequest: op('getSecretRequest', s.getSecretRequest),
    submitSecret: op('submitSecret', s.submitSecret),
    resolveSecretRequest: op('resolveSecretRequest', s.resolveSecretRequest),
    signIn: op('signIn', AuthOperationSchemas.signIn),
    signUp: op('signUp', AuthOperationSchemas.signUp),
    signOut: op('signOut', AuthOperationSchemas.signOut),
    requestPasswordReset: op('requestPasswordReset', AuthOperationSchemas.requestPasswordReset),
    updatePassword: op('updatePassword', AuthOperationSchemas.updatePassword),
    getWorkCapabilities: op('getWorkCapabilities', s.getWorkCapabilities),
    listMyWork: op('listMyWork', s.listMyWork),
    updateMyWork: op('updateMyWork', s.updateMyWork),
    planReviewRequest: op('planReviewRequest', s.planReviewRequest),
    resolveWorkTarget: op('resolveWorkTarget', s.resolveWorkTarget),
    searchVisibleMemory: op('searchVisibleMemory', s.searchVisibleMemory),
    listProjects: op('listProjects', s.listProjects),
    createProject: op('createProject', s.createProject),
    updateProject: op('updateProject', s.updateProject),
    listProjectRepositories: op('listProjectRepositories', s.listProjectRepositories),
    updateProjectRepositoryItems: op(
      'updateProjectRepositoryItems',
      s.updateProjectRepositoryItems
    ),
    listProjectMembers: op('listProjectMembers', s.listProjectMembers),
    updateProjectMemberRole: op('updateProjectMemberRole', s.updateProjectMemberRole),
    removeProjectMember: op('removeProjectMember', s.removeProjectMember),
    createProjectInvitation: op('createProjectInvitation', s.createProjectInvitation),
    listProjectInvitations: op('listProjectInvitations', s.listProjectInvitations),
    revokeProjectInvitation: op('revokeProjectInvitation', s.revokeProjectInvitation),
    acceptProjectInvitation: op('acceptProjectInvitation', s.acceptProjectInvitation),
    listProjectRoomMembers: op('listProjectRoomMembers', s.listProjectRoomMembers),
    revokeProjectRoomAccess: op('revokeProjectRoomAccess', s.revokeProjectRoomAccess),
    listConversations: op('listConversations', s.listConversations),
    createConversation: op('createConversation', s.createConversation),
    listMessages: op('listMessages', s.listMessages),
    getMessage: op('getMessage', s.getMessage),
    getMessageImage: op('getMessageImage', s.getMessageImage),
    getTurnSnapshot: op('getTurnSnapshot', s.getTurnSnapshot),
    submitTurn: op('submitTurn', s.submitTurn),
    getTurn: op('getTurn', s.getTurn),
    retryTurn: op('retryTurn', s.retryTurn),
    cancelTurn: op('cancelTurn', s.cancelTurn),
    getContext: op('getContext', s.getContext),
    getMemoryStatus: op('getMemoryStatus', s.getMemoryStatus),
    patchContext: op('patchContext', s.patchContext),
    restoreContext: op('restoreContext', s.restoreContext),
    listProposals: op('listProposals', s.listProposals),
    resolveProposal: op('resolveProposal', s.resolveProposal),
    listPlans: op('listPlans', s.listPlans),
    listPlanVersions: op('listPlanVersions', s.listPlanVersions),
    connectExecutionAgent: op('connectExecutionAgent', s.connectExecutionAgent),
    shareProjectRoom: op('shareProjectRoom', s.shareProjectRoom),
    getContributionReview: op('getContributionReview', s.getContributionReview),
    updateContributionReview: op('updateContributionReview', s.updateContributionReview),
    listContributionHistory: op('listContributionHistory', s.listContributionHistory),
    pairExecutionHost: op('pairExecutionHost', s.pairExecutionHost),
    revokeExecutionHost: op('revokeExecutionHost', s.revokeExecutionHost),
    listExecutionHosts: op('listExecutionHosts', s.listExecutionHosts),
    dispatchPlanExecution: op('dispatchPlanExecution', s.dispatchPlanExecution),
    setPlanCheckout: op('setPlanCheckout', s.setPlanCheckout),
    getPlanExecution: op('getPlanExecution', s.getPlanExecution),
    listConversationLocalDispatches: op(
      'listConversationLocalDispatches',
      s.listConversationLocalDispatches
    ),
    getLocalDispatch: op('getLocalDispatch', s.getLocalDispatch),
    confirmLocalDispatch: op('confirmLocalDispatch', s.confirmLocalDispatch),
    cancelLocalDispatch: op('cancelLocalDispatch', s.cancelLocalDispatch),
    retryLocalDispatch: op('retryLocalDispatch', s.retryLocalDispatch),
    shareLocalDispatchResult: op('shareLocalDispatchResult', s.shareLocalDispatchResult),
    proposeFollowUpModifyDispatch: op(
      'proposeFollowUpModifyDispatch',
      s.proposeFollowUpModifyDispatch
    ),
    getPlanWork: op('getPlanWork', s.getPlanWork),
    updatePlanWork: op('updatePlanWork', s.updatePlanWork),
    createProjectDeliverable: op('createProjectDeliverable', s.createProjectDeliverable),
    createProjectDeliverableRevision: op(
      'createProjectDeliverableRevision',
      s.createProjectDeliverableRevision
    ),
    completeProjectDeliverableUpload: op(
      'completeProjectDeliverableUpload',
      s.completeProjectDeliverableUpload
    ),
    listProjectDeliverables: op('listProjectDeliverables', s.listProjectDeliverables),
    getProjectDeliverablePreview: op(
      'getProjectDeliverablePreview',
      s.getProjectDeliverablePreview
    ),
    getPlanVersion: op('getPlanVersion', s.getPlanVersion),
    getSnapshot: op('getSnapshot', s.getSnapshot),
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
