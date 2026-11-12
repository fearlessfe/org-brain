import {
  API_PREFIX,
  OperationSchemas,
  WatchProjectSchema,
  type ProjectAssistantBridge,
  type Result
} from '@orca-cloud/project-assistant-contract'
import { parseClientConfig, type ProjectAssistantClientConfig } from './client-config'
import { createHttpTransport } from './http-transport'
import { createSessionOwner } from './session-owner'
import { createAuthActions } from './auth-actions'
import { createTurnWatcher } from './turn-event-stream'
import {
  clientError,
  resultOf,
  type CredentialStore,
  type Parser,
  type PublicSession
} from './client-protocol'

export type ProjectAssistantClient = {
  bridge: ProjectAssistantBridge
  acceptAuthCallback(input: string): Promise<Result<PublicSession>>
  dispose(): void
}
export function createProjectAssistantClient(input: {
  config: ProjectAssistantClientConfig
  credentialStore: CredentialStore
  request?: typeof fetch
}): ProjectAssistantClient {
  const config = parseClientConfig(input.config)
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
        const session = await owner.fresh(ticket.generation)
        const response = await http.json({
          kind: 'api',
          path: `${API_PREFIX}/operations/${name}`,
          body,
          token: session.accessToken,
          signal: ticket.signal
        })
        owner.check(ticket.generation)
        return schema.output.parse(response)
      })
  }
  const bridge = {
    getSession: auth.getSession,
    signIn: auth.signIn,
    signUp: auth.signUp,
    signOut: auth.signOut,
    requestPasswordReset: auth.requestPasswordReset,
    updatePassword: auth.updatePassword,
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
    watchTurn: createTurnWatcher(owner, http),
    watchProject: (raw: unknown) =>
      resultOf<never>(async () => {
        WatchProjectSchema.parse(raw)
        throw clientError('unsupported-capability', 'Project notifications are not available')
      }),
    onSessionChanged: owner.subscribe
  } satisfies ProjectAssistantBridge
  return { bridge, acceptAuthCallback: auth.acceptAuthCallback, dispose: owner.dispose }
}
