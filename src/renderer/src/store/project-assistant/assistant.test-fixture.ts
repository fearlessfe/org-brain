import type { Session } from './assistant-state'
import {
  ContextVersionSchema,
  ConversationIdSchema,
  ConversationSchema,
  MessageSchema,
  PlanVersionSchema,
  ProjectIdSchema,
  ProjectSchema,
  SessionSchema,
  TurnSchema,
  type Project,
  type Conversation,
  type ContextVersion,
  type Turn,
  type Message,
  type PlanVersion,
  type ProjectAssistantBridge,
  type Result,
  type TurnEvent
} from '@orca-cloud/project-assistant-contract'

export const subject = '10000000-0000-4000-8000-000000000001'
export const otherSubject = '10000000-0000-4000-8000-000000000002'
export const project: Project = ProjectSchema.parse({
  id: '20000000-0000-4000-8000-000000000001',
  owner: subject,
  name: 'Launch plan',
  description: 'A project without a working directory',
  status: 'active',
  revision: 1,
  contextVersion: 0,
  updatedAt: '2026-11-12T00:00:00Z'
})
export const otherProject: Project = ProjectSchema.parse({
  ...project,
  id: '20000000-0000-4000-8000-000000000002',
  name: 'Second project'
})
export const conversation: Conversation = ConversationSchema.parse({
  id: '30000000-0000-4000-8000-000000000001',
  projectId: project.id,
  title: 'Initial discussion',
  threadId: 'thread-1',
  resourceId: 'resource-1',
  createdAt: '2026-11-12T00:00:00Z'
})
export const context: ContextVersion = ContextVersionSchema.parse({
  projectId: project.id,
  version: 0,
  entries: [],
  actor: subject,
  createdAt: '2026-11-12T00:00:00Z',
  change: { kind: 'initial' }
})
export const turn: Turn = TurnSchema.parse({
  id: '40000000-0000-4000-8000-000000000001',
  conversationId: conversation.id,
  messageId: '50000000-0000-4000-8000-000000000001',
  requestedBy: subject,
  requestId: '60000000-0000-4000-8000-000000000001',
  inputFingerprint: 'a'.repeat(64),
  mode: { kind: 'chat' },
  attempt: {
    id: '70000000-0000-4000-8000-000000000001',
    turnId: '40000000-0000-4000-8000-000000000001',
    number: 1,
    state: { kind: 'queued' },
    usage: null
  }
})
export const message: Message = MessageSchema.parse({
  id: turn.messageId,
  conversationId: conversation.id,
  turnId: turn.id,
  author: { kind: 'user', subject },
  text: 'Remember the deadline',
  sequence: 1,
  createdAt: '2026-11-12T00:00:00Z'
})
export const planVersion: PlanVersion = PlanVersionSchema.parse({
  planId: '80000000-0000-4000-8000-000000000001',
  version: 1,
  markdown: '# Launch\nKeep scope small.',
  projectId: project.id,
  snapshotId: '90000000-0000-4000-8000-000000000001',
  attemptId: turn.attempt.id,
  contextVersion: 0,
  usage: { inputTokens: 100, outputTokens: 20 }
})
export function ok<T>(value: T): Result<T> {
  return { kind: 'ok', value }
}
export function unsupported(): Result<never> {
  return {
    kind: 'error',
    error: { code: 'unsupported-capability', message: 'Not available', retryable: false }
  }
}
export function deferred<T>() {
  let resolve: (value: T) => void = () => {
    throw new Error('Deferred has not initialized')
  }
  const promise = new Promise<T>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}
type AssistantFixture = {
  bridge: ProjectAssistantBridge
  sessionListeners: Set<Parameters<ProjectAssistantBridge['onSessionChanged']>[0]>
  turnListeners: Set<Parameters<ProjectAssistantBridge['watchTurn']>[1]>
  projectListeners: Set<Parameters<ProjectAssistantBridge['watchProject']>[1]>
  emitSession(value: Session): void
  emitTurn(event: Result<TurnEvent>): void
  emitProject(event: Parameters<Parameters<ProjectAssistantBridge['watchProject']>[1]>[0]): void
}
export function createAssistantFixture(): AssistantFixture {
  let session: Session = SessionSchema.parse({
    kind: 'signed-in',
    subject,
    email: 'fixture@example.test'
  })
  const sessionListeners = new Set<Parameters<ProjectAssistantBridge['onSessionChanged']>[0]>()
  const turnListeners = new Set<Parameters<ProjectAssistantBridge['watchTurn']>[1]>()
  const projectListeners = new Set<Parameters<ProjectAssistantBridge['watchProject']>[1]>()
  const bridge: ProjectAssistantBridge = {
    getWorkCapabilities: async () => unsupported(),
    listMyWork: async () => unsupported(),
    updateMyWork: async () => unsupported(),
    planReviewRequest: async () => unsupported(),
    resolveWorkTarget: async () => unsupported(),
    searchVisibleMemory: async () => unsupported(),
    getCapabilities: async () => unsupported(),
    getSession: async () => ok(session),
    signIn: async () => ok(session),
    signUp: async () => ok({ kind: 'confirmation-required' }),
    signOut: async () => {
      session = { kind: 'signed-out' }
      sessionListeners.forEach((listener) => listener(session))
      return ok(session)
    },
    requestPasswordReset: async () => ok({ kind: 'requested' }),
    updatePassword: async () => ok({ kind: 'updated' }),
    getUserRequestCapability: async () => unsupported(),
    getUserRequest: async () => unsupported(),
    answerUserRequest: async () => unsupported(),
    officeConnector: async () => unsupported(),
    personalConnector: async () => unsupported(),
    getSecretCapability: async () => unsupported(),
    getSecretRequest: async () => unsupported(),
    submitSecret: async () => unsupported(),
    resolveSecretRequest: async () => unsupported(),
    onSessionChanged: (listener) => {
      sessionListeners.add(listener)
      return () => {
        sessionListeners.delete(listener)
      }
    },
    listProjects: async () => ok({ items: [project, otherProject], nextCursor: null }),
    createProject: async () => ok(project),
    updateProject: async () => ok(project),
    listProjectRepositories: async ({ projectId }) =>
      ok({ projectId: ProjectIdSchema.parse(projectId), revision: 1, items: [] }),
    updateProjectRepositoryItems: async ({ projectId, expectedRevision }) =>
      ok({
        projectId: ProjectIdSchema.parse(projectId),
        revision: expectedRevision + 1,
        items: []
      }),
    listProjectMembers: async () => unsupported(),
    updateProjectMemberRole: async () => unsupported(),
    removeProjectMember: async () => unsupported(),
    createProjectInvitation: async () => unsupported(),
    listProjectInvitations: async () => unsupported(),
    revokeProjectInvitation: async () => unsupported(),
    acceptProjectInvitation: async () => unsupported(),
    listProjectRoomMembers: async () => unsupported(),
    revokeProjectRoomAccess: async () => unsupported(),
    listConversationLocalDispatches: async ({ projectId, conversationId }) =>
      ok({
        projectId: ProjectIdSchema.parse(projectId),
        conversationId: ConversationIdSchema.parse(conversationId),
        items: []
      }),
    getLocalDispatch: async () => unsupported(),
    confirmLocalDispatch: async () => unsupported(),
    cancelLocalDispatch: async () => unsupported(),
    retryLocalDispatch: async () => unsupported(),
    shareLocalDispatchResult: async () => unsupported(),
    proposeFollowUpModifyDispatch: async () => unsupported(),
    listConversations: async ({ projectId }) =>
      ok({ items: projectId === project.id ? [conversation] : [], nextCursor: null }),
    createConversation: async () => ok(conversation),
    listMessages: async () => ok({ items: [], nextCursor: null }),
    submitTurn: async () => ok(turn),
    getTurn: async () => ok(turn),
    cancelTurn: async () =>
      ok({ ...turn, attempt: { ...turn.attempt, state: { kind: 'cancelled', checkpoint: 0 } } }),
    retryTurn: async () => ok(turn),
    getContext: async () => ok(context),
    getMemoryStatus: async () =>
      ok({
        kind: 'synced',
        contextVersion: context.version,
        cleanup: { kind: 'clear-at-last-check' }
      }),
    patchContext: async () => unsupported(),
    restoreContext: async () => unsupported(),
    listProposals: async () => unsupported(),
    resolveProposal: async () => unsupported(),
    listPlans: async () => ok({ items: [], nextCursor: null }),
    listPlanVersions: async () => ok({ items: [planVersion], nextCursor: null }),
    shareProjectRoom: async () => unsupported(),
    getContributionReview: async () => unsupported(),
    updateContributionReview: async () => unsupported(),
    listContributionHistory: async () => unsupported(),
    listExecutionHosts: async () => unsupported(),
    revokeExecutionHost: async () => unsupported(),
    pairExecutionHost: async () => unsupported(),
    dispatchPlanExecution: async () => unsupported(),
    setPlanCheckout: async () => unsupported(),
    getPlanExecution: async () => unsupported(),
    connectExecutionAgent: async () => unsupported(),
    getPlanWork: async () => unsupported(),
    updatePlanWork: async () => unsupported(),
    createProjectDeliverable: async () => unsupported(),
    createProjectDeliverableRevision: async () => unsupported(),
    completeProjectDeliverableUpload: async () => unsupported(),
    listProjectDeliverables: async () => unsupported(),
    getProjectDeliverablePreview: async () => unsupported(),
    getPlanVersion: async () => ok(planVersion),
    getSnapshot: async () => unsupported(),
    getMessage: async () => unsupported(),
    getMessageImage: async () => unsupported(),
    getTurnSnapshot: async () => unsupported(),
    watchTurn: async (_, listener) => {
      turnListeners.add(listener)
      return ok({
        unsubscribe: () => {
          turnListeners.delete(listener)
        }
      })
    },
    watchProject: async (_, listener) => {
      projectListeners.add(listener)
      return ok({
        unsubscribe: () => {
          projectListeners.delete(listener)
        }
      })
    }
  }
  return {
    bridge,
    sessionListeners,
    turnListeners,
    projectListeners,
    emitSession(value: typeof session) {
      session = value
      sessionListeners.forEach((listener) => listener(value))
    },
    emitTurn(event: Result<TurnEvent>) {
      turnListeners.forEach((listener) => listener(event))
    },
    emitProject(event: Parameters<Parameters<ProjectAssistantBridge['watchProject']>[1]>[0]) {
      projectListeners.forEach((listener) => listener(event))
    }
  }
}
