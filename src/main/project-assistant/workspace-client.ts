import { projectCatalogWithFolders } from './workspace-project-folders'
import {
  API_PREFIX,
  WORK_ACTIVITY_HEADER,
  CapabilitiesSchema,
  MEMBER_LABELS_HEADER,
  OperationSchemas,
  REVOCATION_ERRORS_HEADER,
  type ProjectAssistantBridge,
  type Result
} from '@orca-cloud/project-assistant-contract'
import type { WorkspaceConnection } from './client-config'
import { createHttpTransport } from './http-transport'
import { createSessionOwner } from './session-owner'
import { createAuthActions } from './auth-actions'
import { createTurnWatcher } from './turn-event-stream'
import { createProjectChangeWatcher, type OpenProjectChannel } from './realtime-subscription'
import {
  clientError,
  resultOf,
  type CredentialStore,
  type Parser,
  type PublicSession
} from './client-protocol'

export type ProjectAssistantClient = {
  bridge: ProjectAssistantBridge
  readRelaySession(): Promise<{ subject: string; accessToken: string } | null>
  acceptAuthCallback(input: string): Promise<Result<PublicSession>>
  dispose(): void
}
export function createWorkspaceClient(input: {
  config: WorkspaceConnection
  credentialStore: CredentialStore
  request?: typeof fetch
  openChannel?: OpenProjectChannel
  prepareFolder?: (subject: string, projectId: string, projectName: string) => Promise<void>
}): ProjectAssistantClient {
  const { config } = input
  const http = createHttpTransport(config, input.request)
  const owner = createSessionOwner(input.credentialStore, http)
  const auth = createAuthActions(config, http, owner, input.credentialStore)
  function operation<T>(name: string, schema: { input: Parser<unknown>; output: Parser<T> }) {
    return (raw: unknown): Promise<Result<T>> =>
      resultOf(async () => {
        let body: unknown
        try {
          body = schema.input.parse(raw)
        } catch {
          throw clientError('invalid-input', 'Invalid project assistant operation')
        }
        const ticket = owner.snapshot()
        const response = await owner.withSession(ticket.generation, (session) =>
          http.json({
            kind: 'api',
            path: `${API_PREFIX}/operations/${name}`,
            body,
            ...((name === 'officeConnector' || name === 'personalConnector') && {
              timeoutMs: 75000
            }),
            ...((name === 'getContributionReview' ||
              name === 'listProjectMembers' ||
              name === 'listProjectRoomMembers') && {
              headers: { [MEMBER_LABELS_HEADER]: '1' }
            }),
            ...(['listMyWork', 'resolveWorkTarget', 'getWorkCapabilities'].includes(name) && {
              headers: { [WORK_ACTIVITY_HEADER]: '1' }
            }),
            ...(name === 'getTurn' && {
              headers: { [REVOCATION_ERRORS_HEADER]: '1' }
            }),
            token: session.accessToken,
            signal: ticket.signal
          })
        )
        owner.check(ticket.generation)
        return schema.output.parse(response)
      })
  }
  function connection<T extends { endpoint: string }>(
    name: string,
    schema: { input: Parser<unknown>; output: Parser<T> },
    path: string
  ) {
    return async (raw: unknown): Promise<Result<T>> => {
      const result = await operation(name, schema)(raw)
      if (result.kind === 'error') {
        return result
      }
      return { kind: 'ok', value: { ...result.value, endpoint: config.apiUrl + API_PREFIX + path } }
    }
  }
  function submitCredential(raw: unknown) {
    return operation(
      'submitSecret',
      OperationSchemas.submitSecret
    )(raw).then((result) =>
      result.kind === 'error'
        ? {
            kind: 'error' as const,
            error: { ...result.error, message: 'Credential submission could not be completed' }
          }
        : result
    )
  }
  const schemas = OperationSchemas
  const bridge = {
    getCapabilities: () =>
      resultOf(async () =>
        CapabilitiesSchema.parse(
          await http.json({
            kind: 'api',
            path: `${API_PREFIX}/capabilities`,
            method: 'GET',
            signal: owner.snapshot().signal
          })
        )
      ),
    getSession: auth.getSession,
    signIn: auth.signIn,
    signUp: auth.signUp,
    signOut: auth.signOut,
    requestPasswordReset: auth.requestPasswordReset,
    updatePassword: auth.updatePassword,
    getUserRequestCapability: operation(
      'getUserRequestCapability',
      OperationSchemas.getUserRequestCapability
    ),
    getUserRequest: operation('getUserRequest', OperationSchemas.getUserRequest),
    answerUserRequest: operation('answerUserRequest', OperationSchemas.answerUserRequest),
    officeConnector: async (raw: unknown) => {
      const result = await operation('officeConnector', OperationSchemas.officeConnector)(raw)
      return result.kind === 'error'
        ? {
            kind: 'error' as const,
            error: { ...result.error, message: 'Office connector unavailable' }
          }
        : result
    },
    personalConnector: async (raw: unknown) => {
      const result = await operation('personalConnector', OperationSchemas.personalConnector)(raw)
      return result.kind === 'error'
        ? {
            kind: 'error' as const,
            error: { ...result.error, message: 'Personal connector unavailable' }
          }
        : result
    },
    getSecretCapability: operation('getSecretCapability', OperationSchemas.getSecretCapability),
    getSecretRequest: operation('getSecretRequest', OperationSchemas.getSecretRequest),
    submitSecret: submitCredential,
    resolveSecretRequest: operation('resolveSecretRequest', OperationSchemas.resolveSecretRequest),
    getWorkCapabilities: operation('getWorkCapabilities', schemas.getWorkCapabilities),
    listMyWork: operation('listMyWork', schemas.listMyWork),
    updateMyWork: operation('updateMyWork', schemas.updateMyWork),
    planReviewRequest: operation('planReviewRequest', schemas.planReviewRequest),
    resolveWorkTarget: operation('resolveWorkTarget', schemas.resolveWorkTarget),
    searchVisibleMemory: operation('searchVisibleMemory', schemas.searchVisibleMemory),
    listProjects: operation('listProjects', schemas.listProjects),
    createProject: operation('createProject', schemas.createProject),
    updateProject: operation('updateProject', schemas.updateProject),
    listProjectRepositories: operation('listProjectRepositories', schemas.listProjectRepositories),
    updateProjectRepositoryItems: operation(
      'updateProjectRepositoryItems',
      schemas.updateProjectRepositoryItems
    ),
    listProjectMembers: operation('listProjectMembers', schemas.listProjectMembers),
    updateProjectMemberRole: operation('updateProjectMemberRole', schemas.updateProjectMemberRole),
    removeProjectMember: operation('removeProjectMember', schemas.removeProjectMember),
    createProjectInvitation: operation('createProjectInvitation', schemas.createProjectInvitation),
    listProjectInvitations: operation(
      'listProjectInvitations',
      OperationSchemas.listProjectInvitations
    ),
    revokeProjectInvitation: operation(
      'revokeProjectInvitation',
      OperationSchemas.revokeProjectInvitation
    ),
    acceptProjectInvitation: operation(
      'acceptProjectInvitation',
      OperationSchemas.acceptProjectInvitation
    ),
    listProjectRoomMembers: operation(
      'listProjectRoomMembers',
      OperationSchemas.listProjectRoomMembers
    ),
    revokeProjectRoomAccess: operation(
      'revokeProjectRoomAccess',
      OperationSchemas.revokeProjectRoomAccess
    ),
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
    shareProjectRoom: operation('shareProjectRoom', OperationSchemas.shareProjectRoom),
    getContributionReview: operation('getContributionReview', schemas.getContributionReview),
    updateContributionReview: operation(
      'updateContributionReview',
      schemas.updateContributionReview
    ),
    listContributionHistory: operation('listContributionHistory', schemas.listContributionHistory),
    revokeExecutionHost: operation('revokeExecutionHost', OperationSchemas.revokeExecutionHost),
    listExecutionHosts: operation('listExecutionHosts', OperationSchemas.listExecutionHosts),
    dispatchPlanExecution: operation('dispatchPlanExecution', schemas.dispatchPlanExecution),
    setPlanCheckout: operation('setPlanCheckout', OperationSchemas.setPlanCheckout),
    getPlanExecution: operation('getPlanExecution', OperationSchemas.getPlanExecution),
    listConversationLocalDispatches: operation(
      'listConversationLocalDispatches',
      OperationSchemas.listConversationLocalDispatches
    ),
    getLocalDispatch: operation('getLocalDispatch', OperationSchemas.getLocalDispatch),
    confirmLocalDispatch: operation('confirmLocalDispatch', OperationSchemas.confirmLocalDispatch),
    cancelLocalDispatch: operation('cancelLocalDispatch', OperationSchemas.cancelLocalDispatch),
    retryLocalDispatch: operation('retryLocalDispatch', OperationSchemas.retryLocalDispatch),
    shareLocalDispatchResult: operation(
      'shareLocalDispatchResult',
      OperationSchemas.shareLocalDispatchResult
    ),
    proposeFollowUpModifyDispatch: operation(
      'proposeFollowUpModifyDispatch',
      OperationSchemas.proposeFollowUpModifyDispatch
    ),
    pairExecutionHost: connection(
      'pairExecutionHost',
      OperationSchemas.pairExecutionHost,
      '/execution-host'
    ),
    connectExecutionAgent: connection(
      'connectExecutionAgent',
      OperationSchemas.connectExecutionAgent,
      '/execution-context/mcp'
    ),
    getPlanWork: operation('getPlanWork', OperationSchemas.getPlanWork),
    updatePlanWork: operation('updatePlanWork', OperationSchemas.updatePlanWork),
    createProjectDeliverable: operation(
      'createProjectDeliverable',
      OperationSchemas.createProjectDeliverable
    ),
    createProjectDeliverableRevision: operation(
      'createProjectDeliverableRevision',
      OperationSchemas.createProjectDeliverableRevision
    ),
    completeProjectDeliverableUpload: operation(
      'completeProjectDeliverableUpload',
      OperationSchemas.completeProjectDeliverableUpload
    ),
    listProjectDeliverables: operation(
      'listProjectDeliverables',
      OperationSchemas.listProjectDeliverables
    ),
    getProjectDeliverablePreview: operation(
      'getProjectDeliverablePreview',
      OperationSchemas.getProjectDeliverablePreview
    ),
    getPlanVersion: operation('getPlanVersion', OperationSchemas.getPlanVersion),
    getSnapshot: operation('getSnapshot', OperationSchemas.getSnapshot),
    watchTurn: createTurnWatcher(owner, http),
    watchProject: createProjectChangeWatcher({
      config,
      owner,
      http,
      openChannel: input.openChannel
    }),
    onSessionChanged: owner.subscribe
  } satisfies ProjectAssistantBridge
  return {
    bridge: { ...bridge, ...projectCatalogWithFolders(bridge, owner, input.prepareFolder) },
    acceptAuthCallback: auth.acceptAuthCallback,
    dispose: owner.dispose,
    async readRelaySession() {
      const ticket = owner.snapshot()
      if (!(await owner.peek())) {
        return null
      }
      const { subject, accessToken } = await owner.fresh(ticket.generation)
      owner.check(ticket.generation)
      return { subject, accessToken }
    }
  }
}
