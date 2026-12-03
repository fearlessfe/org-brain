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
export type AssistantState = {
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
  openInspection: { planId: PlanId; submission: number } | null
  inspectionDrafts: Record<string, DeliveryCheckDraft[]>
  context: Resource<ContextVersion>
  memoryStatus: Resource<OperationOutput<'getMemoryStatus'>>
  contextHistory: Resource<ContextVersion>
  proposals: Resource<OperationOutput<'listProposals'>>
  plans: Resource<OperationOutput<'listPlans'>>
  planVersions: Resource<OperationOutput<'listPlanVersions'>>
  planWork: Resource<OperationOutput<'getPlanWork'> & { planId: PlanId }>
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
  planExecution: Resource<OperationOutput<'getPlanExecution'> & { planId: PlanId }>
  planVersion: Resource<PlanVersion>
  turn: TurnView | null
  source: Resource<Message | PlanVersion>
  snapshot: Resource<Snapshot>
  pending: string | null
  actionError: ApiError | null
  subscriptionError: ApiError | null
}
export function initialAssistantState(): AssistantState {
  return {
    session: { kind: 'idle' },
    projects: { kind: 'idle' },
    projectId: null,
    selectedProject: null,
    conversations: { kind: 'idle' },
    conversationId: null,
    activeTab: 'chat',
    messages: { kind: 'idle' },
    messageHistory: 'latest',
    planSelection: null,
    openInspection: null,
    inspectionDrafts: {},
    context: { kind: 'idle' },
    memoryStatus: { kind: 'idle' },
    contextHistory: { kind: 'idle' },
    proposals: { kind: 'idle' },
    plans: { kind: 'idle' },
    planVersions: { kind: 'idle' },
    planWork: { kind: 'idle' },
    contributionReview: { kind: 'idle' },
    workEvidence: { kind: 'idle' },
    reviewMessages: { kind: 'idle' },
    contributionHistory: { kind: 'idle' },
    executionHosts: { kind: 'idle' },
    planExecution: { kind: 'idle' },
    planVersion: { kind: 'idle' },
    turn: null,
    source: { kind: 'idle' },
    snapshot: { kind: 'idle' },
    pending: null,
    actionError: null,
    subscriptionError: null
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
