import { assistantErrorMessages } from './assistant-error-messages'
import type {
  ApiError,
  ContextVersion,
  ConversationId,
  Message,
  OperationOutput,
  PlanVersion,
  PlanId,
  ProjectAssistantBridge,
  ProjectId,
  Project,
  Result,
  Turn,
  Snapshot,
  ResponsePart
} from '@orca-cloud/project-assistant-contract'

export type Session = Extract<
  Awaited<ReturnType<ProjectAssistantBridge['getSession']>>,
  { kind: 'ok' }
>['value']
export type Resource<T> =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready'; value: T }
  | { kind: 'error'; error: ApiError }
export type TurnView = {
  turn: Turn
  text: string
  parts?: ResponsePart[]
  sequence: number
  savedContextVersion: number | null
  streamError: ApiError | null
}
export type AssistantTab = 'repositories' | 'chat' | 'context' | 'proposals' | 'plans'
export type DeliveryCheckDraft = { criterion: string; passed: boolean; note: string }
export type LocalExecutionComposerConfig = {
  enabled: boolean
  mode: 'inspect-only' | 'propose-modify'
  preferredAgent: 'auto' | 'codex' | 'claude' | 'kimi' | 'pi'
  hostId: string | null
}
export type LocalSessionPaneTarget = {
  dispatchId: string
  projectId: string
  worktreeId: string
  worktreeName: string
  agent: string
}
export type WorkspacePage = 'project' | 'work' | 'memory'
export type AssistantState = {
  roomAccessRevision: number
  workRevision: number
  workspacePage: WorkspacePage
  workCapabilities: Resource<OperationOutput<'getWorkCapabilities'>>
  workCount: number | null
  workRisk: boolean
  capabilities?: Resource<
    Extract<Awaited<ReturnType<ProjectAssistantBridge['getCapabilities']>>, { kind: 'ok' }>['value']
  >
  session: Resource<Session>
  secretCapability?: Resource<OperationOutput<'getSecretCapability'>>
  userRequestCapability?: Resource<OperationOutput<'getUserRequestCapability'>>
  projects: Resource<OperationOutput<'listProjects'>>
  projectId: ProjectId | null
  selectedProject: Project | null
  conversations: Resource<OperationOutput<'listConversations'>>
  conversationId: ConversationId | null
  activeTab: AssistantTab
  messages: Resource<OperationOutput<'listMessages'>>
  messageHistory: 'latest' | 'legacy'
  planSelection: { planId: PlanId; version: 'latest' | number } | null
  workDispatch: string | null
  openInspection: { planId: PlanId; submission: number } | null
  inspectionDrafts: Record<string, DeliveryCheckDraft[]>
  context: Resource<ContextVersion>
  memoryStatus: Resource<OperationOutput<'getMemoryStatus'>>
  contextHistory: Resource<ContextVersion>
  proposals: Resource<OperationOutput<'listProposals'>>
  plans: Resource<OperationOutput<'listPlans'>>
  planVersions: Resource<OperationOutput<'listPlanVersions'>>
  planWork: Resource<OperationOutput<'getPlanWork'> & { planId: PlanId }>
  deliverables: Resource<OperationOutput<'listProjectDeliverables'> & { planId: PlanId }>
  contributionReview: Resource<
    OperationOutput<'getContributionReview'> & {
      planId: PlanId
      selectedVersion: 'latest' | number
    }
  >
  workEvidence: Resource<{
    planId: PlanId
    revision: number
    event: OperationOutput<'getPlanWork'>['events'][number] | null
  }>
  reviewMessages: Resource<OperationOutput<'listMessages'> & { roomId: ConversationId }>
  contributionHistory: Resource<OperationOutput<'listContributionHistory'> & { reviewId: string }>
  executionHosts: Resource<OperationOutput<'listExecutionHosts'>>
  localExecution: LocalExecutionComposerConfig
  localDispatches: Resource<OperationOutput<'listConversationLocalDispatches'>>
  localSessionPane: LocalSessionPaneTarget | null
  projectMembers: Resource<OperationOutput<'listProjectMembers'>>
  projectInvitations: Resource<OperationOutput<'listProjectInvitations'>>
  roomMembers: Resource<OperationOutput<'listProjectRoomMembers'>>
  planExecution: Resource<OperationOutput<'getPlanExecution'> & { planId: PlanId }>
  planVersion: Resource<PlanVersion>
  turn: TurnView | null
  source: Resource<Message | PlanVersion>
  snapshot: Resource<Snapshot>
  pending: string | null
  actionError: ApiError | null
  subscriptionError: ApiError | null
}
export function emptyRoomEvidence() {
  return {
    context: { kind: 'idle' as const },
    memoryStatus: { kind: 'idle' as const },
    contextHistory: { kind: 'idle' as const },
    proposals: { kind: 'idle' as const },
    planSelection: null,
    workDispatch: null,
    openInspection: null,
    inspectionDrafts: {},
    plans: { kind: 'idle' as const },
    planVersions: { kind: 'idle' as const },
    planWork: { kind: 'idle' as const },
    deliverables: { kind: 'idle' as const },
    contributionReview: { kind: 'idle' as const },
    workEvidence: { kind: 'idle' as const },
    reviewMessages: { kind: 'idle' as const },
    contributionHistory: { kind: 'idle' as const },
    planExecution: { kind: 'idle' as const },
    planVersion: { kind: 'idle' as const },
    source: { kind: 'idle' as const },
    snapshot: { kind: 'idle' as const }
  }
}

export function projectScopedInitialState() {
  return {
    ...emptyRoomEvidence(),
    conversationId: null,
    activeTab: 'chat' as const,
    conversations: { kind: 'idle' as const },
    messages: { kind: 'idle' as const },
    messageHistory: 'latest' as const,
    executionHosts: { kind: 'idle' as const },
    localExecution: {
      enabled: false,
      mode: 'inspect-only' as const,
      preferredAgent: 'auto' as const,
      hostId: null
    },
    localDispatches: { kind: 'idle' as const },
    localSessionPane: null,
    projectMembers: { kind: 'idle' as const },
    projectInvitations: { kind: 'idle' as const },
    roomMembers: { kind: 'idle' as const },
    turn: null,
    pending: null,
    actionError: null,
    subscriptionError: null
  }
}

export function initialAssistantState(): AssistantState {
  return {
    roomAccessRevision: 0,
    workRevision: 0,
    workspacePage: 'project',
    workCapabilities: { kind: 'idle' },
    workCount: null,
    workRisk: false,
    session: { kind: 'idle' },
    projects: { kind: 'idle' },
    projectId: null,
    selectedProject: null,
    ...projectScopedInitialState()
  }
}
export const connectionError: ApiError = {
  code: 'service-unavailable',
  message: assistantErrorMessages.serviceUnreachable,
  retryable: true
}
export async function safely<T>(request: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await request()
  } catch {
    return { kind: 'error', error: connectionError }
  }
}
export { isActiveTurn } from '../../../../shared/project-assistant-room-turn'
