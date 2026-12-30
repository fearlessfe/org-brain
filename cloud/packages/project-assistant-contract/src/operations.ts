import { PersonalWorkOperations } from './personal-work.js'
import { VisibleMemoryOperations } from './visible-memory.js'
import {
  LocalDispatchOperations,
  LocalExecutionGrantSchema,
  ProjectExecutionOperations,
  RoomCliIntentSchema
} from './execution.js'
import { ContributionReviewOperations } from './contribution-review.js'
import { PlanWorkOperations } from './plan-work.js'
import { ProjectDeliverableOperations } from './deliverables.js'
import { z } from 'zod'
import { ExecutionCheckoutSchema } from './execution.js'
import { MemoryIndexStatusSchema } from './memory-status.js'
import { UserRequestOperationSchemas } from './user-requests.js'
import { OfficeConnectorOperation } from './office-connectors.js'
import { PersonalConnectorOperation } from './personal-connectors.js'
import { SecretOperationSchemas } from './cloud-secrets.js'
import { ContextPatchSchema, ContextProposalSchema, ContextVersionSchema } from './context.js'
import { EventCursorSchema, MessageSchema, TurnModeSchema, TurnSchema } from './generation.js'
import {
  MAX_MESSAGE_IMAGES,
  MessageImageDataSchema,
  MessageImageInputSchema
} from './message-images.js'
import {
  AttemptIdSchema,
  ConversationIdSchema,
  ImageIdSchema,
  MessageIdSchema,
  PlanIdSchema,
  ProjectIdSchema,
  ProposalIdSchema,
  RequestIdSchema,
  SnapshotIdSchema,
  TurnIdSchema,
  VersionSchema
} from './identity.js'
import {
  ConversationSchema,
  PageCursorSchema,
  PageRequestSchema,
  PlanSchema,
  ProjectMemberOperations,
  ProjectSchema,
  TitleSchema,
  WorkspaceRepositoriesSchema,
  WorkspaceRepositoryItemInputsSchema,
  WorkspaceRepositoryItemsSchema
} from './project.js'
import { PlanVersionSchema, SnapshotSchema } from './snapshot.js'

const ProjectRequestSchema = z.object({ projectId: ProjectIdSchema }).strict()
const TurnRequestSchema = z.object({ turnId: TurnIdSchema }).strict()
const AttemptCommandSchema = TurnRequestSchema.extend({
  expectedAttemptId: AttemptIdSchema,
  requestId: RequestIdSchema
}).strict()
export const SubmitTurnSchema = z
  .object({
    conversationId: ConversationIdSchema,
    requestId: RequestIdSchema,
    text: z.string().max(48_000),
    images: z.array(MessageImageInputSchema).min(1).max(MAX_MESSAGE_IMAGES).optional(),
    mode: TurnModeSchema,
    roomCli: RoomCliIntentSchema.optional(),
    localExecutionGrant: LocalExecutionGrantSchema.optional(),
    secretInteractions: z.literal(1).optional(),
    userInteractions: z.literal(1).optional()
  })
  .strict()
  .refine(
    (input) =>
      input.text.trim().length > 0 || (input.images !== undefined && input.images.length > 0),
    'Message is empty'
  )
export const WatchTurnSchema = TurnRequestSchema.extend({ after: EventCursorSchema.optional() })
  .strict()
  .refine(
    (value) => value.after === undefined || value.after.turnId === value.turnId,
    'Cursor belongs to another turn'
  )

export const OperationSchemas = {
  getWorkCapabilities: {
    input: z.object({}).strict(),
    output: z
      .object({
        personalWork: z.boolean(),
        visibleMemory: z.boolean(),
        workActivity: z.boolean().optional()
      })
      .strict()
  },
  ...PersonalWorkOperations,
  ...VisibleMemoryOperations,
  ...PlanWorkOperations,
  ...ProjectDeliverableOperations,
  ...ProjectExecutionOperations,
  ...LocalDispatchOperations,
  ...ContributionReviewOperations,
  ...ProjectMemberOperations,
  officeConnector: OfficeConnectorOperation,
  personalConnector: PersonalConnectorOperation,
  ...SecretOperationSchemas,
  ...UserRequestOperationSchemas,
  listProjects: {
    input: PageRequestSchema.extend({
      includeCheckout: z.literal(true).optional(),
      includeChangeSequence: z.literal(true).optional(),
      includeRepositories: z.literal(true).optional(),
      includeRole: z.literal(true).optional()
    }).strict(),
    output: z
      .object({ items: z.array(ProjectSchema), nextCursor: PageCursorSchema.nullable() })
      .strict()
  },
  createProject: {
    input: z
      .object({
        requestId: RequestIdSchema,
        name: TitleSchema,
        description: z.string().max(4000).default('')
      })
      .strict(),
    output: ProjectSchema
  },
  updateProject: {
    input: ProjectRequestSchema.extend({
      requestId: RequestIdSchema,
      expectedRevision: VersionSchema.min(1),
      change: z.discriminatedUnion('kind', [
        z
          .object({ kind: z.literal('checkout'), checkout: ExecutionCheckoutSchema.nullable() })
          .strict(),
        z
          .object({ kind: z.literal('repositories'), repositories: WorkspaceRepositoriesSchema })
          .strict(),
        z.object({ kind: z.literal('rename'), name: TitleSchema }).strict(),
        z.object({ kind: z.literal('archive') }).strict(),
        z.object({ kind: z.literal('restore') }).strict()
      ])
    }).strict(),
    output: ProjectSchema
  },
  listProjectRepositories: {
    input: ProjectRequestSchema,
    output: z
      .object({
        projectId: ProjectIdSchema,
        revision: VersionSchema.min(1),
        items: WorkspaceRepositoryItemsSchema
      })
      .strict()
  },
  updateProjectRepositoryItems: {
    input: ProjectRequestSchema.extend({
      requestId: RequestIdSchema,
      expectedRevision: VersionSchema.min(1),
      items: WorkspaceRepositoryItemInputsSchema
    }).strict(),
    output: z
      .object({
        projectId: ProjectIdSchema,
        revision: VersionSchema.min(1),
        items: WorkspaceRepositoryItemsSchema
      })
      .strict()
  },
  listConversations: {
    input: PageRequestSchema.extend({ projectId: ProjectIdSchema }).strict(),
    output: z
      .object({ items: z.array(ConversationSchema), nextCursor: PageCursorSchema.nullable() })
      .strict()
  },
  createConversation: {
    input: ProjectRequestSchema.extend({ requestId: RequestIdSchema, title: TitleSchema }).strict(),
    output: ConversationSchema
  },
  listMessages: {
    input: PageRequestSchema.extend({
      conversationId: ConversationIdSchema,
      direction: z.literal('latest').optional(),
      includeActiveTurn: z.literal(true).optional()
    }).strict(),
    output: z
      .object({
        items: z.array(MessageSchema),
        nextCursor: PageCursorSchema.nullable(),
        activeTurnId: TurnIdSchema.nullable().optional()
      })
      .strict()
  },
  getMessage: { input: z.object({ messageId: MessageIdSchema }).strict(), output: MessageSchema },
  getMessageImage: {
    input: z.object({ imageId: ImageIdSchema }).strict(),
    output: MessageImageDataSchema
  },
  getTurnSnapshot: { input: TurnRequestSchema, output: SnapshotSchema },
  submitTurn: { input: SubmitTurnSchema, output: TurnSchema },
  getTurn: { input: TurnRequestSchema, output: TurnSchema },
  retryTurn: { input: AttemptCommandSchema, output: TurnSchema },
  cancelTurn: { input: AttemptCommandSchema, output: TurnSchema },
  getContext: {
    input: ProjectRequestSchema.extend({ version: VersionSchema.optional() }).strict(),
    output: ContextVersionSchema
  },
  getMemoryStatus: { input: ProjectRequestSchema, output: MemoryIndexStatusSchema },
  patchContext: {
    input: ProjectRequestSchema.extend({
      requestId: RequestIdSchema,
      expectedVersion: VersionSchema,
      patch: ContextPatchSchema
    }).strict(),
    output: ContextVersionSchema
  },
  restoreContext: {
    input: ProjectRequestSchema.extend({
      requestId: RequestIdSchema,
      expectedVersion: VersionSchema,
      fromVersion: VersionSchema
    }).strict(),
    output: ContextVersionSchema
  },
  listProposals: {
    input: PageRequestSchema.extend({ projectId: ProjectIdSchema }).strict(),
    output: z
      .object({ items: z.array(ContextProposalSchema), nextCursor: PageCursorSchema.nullable() })
      .strict()
  },
  resolveProposal: {
    input: z
      .object({
        proposalId: ProposalIdSchema,
        requestId: RequestIdSchema,
        expectedVersion: VersionSchema,
        decision: z.enum(['accept', 'reject'])
      })
      .strict(),
    output: ContextProposalSchema
  },
  listPlans: {
    input: PageRequestSchema.extend({ projectId: ProjectIdSchema }).strict(),
    output: z
      .object({ items: z.array(PlanSchema), nextCursor: PageCursorSchema.nullable() })
      .strict()
  },
  listPlanVersions: {
    input: PageRequestSchema.extend({ planId: PlanIdSchema }).strict(),
    output: z
      .object({ items: z.array(PlanVersionSchema), nextCursor: PageCursorSchema.nullable() })
      .strict()
  },
  getPlanVersion: {
    input: z.object({ planId: PlanIdSchema, version: VersionSchema.min(1) }).strict(),
    output: PlanVersionSchema
  },
  getSnapshot: {
    input: z.object({ snapshotId: SnapshotIdSchema }).strict(),
    output: SnapshotSchema
  }
} as const

export type Operation = keyof typeof OperationSchemas
export type OperationInput<K extends Operation> = z.input<(typeof OperationSchemas)[K]['input']>
export type OperationOutput<K extends Operation> = z.infer<(typeof OperationSchemas)[K]['output']>
