import { z } from 'zod'
import { DeliverableSubmissionSchema } from './deliverables.js'
import { GitRepositorySchema } from './execution.js'
import {
  MessageIdSchema,
  PlanIdSchema,
  RequestIdSchema,
  SubjectSchema,
  TimestampSchema,
  VersionSchema
} from './identity.js'

const note = z.string().trim().min(1).max(4000)
const criterion = z.string().trim().min(1).max(500)
const criteria = z
  .array(criterion)
  .min(1)
  .max(20)
  .refine((items) => new Set(items).size === items.length, 'Duplicate criterion')
export const WorkStageSchema = z.enum([
  'discussion',
  'approved',
  'deferred',
  'changes-requested',
  'ready',
  'in-progress',
  'submitted',
  'rework',
  'accepted'
])
export const WorkActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('approve'), reason: note, criteria }).strict(),
  z.object({ kind: z.literal('defer'), reason: note }).strict(),
  z.object({ kind: z.literal('request-changes'), reason: note }).strict(),
  z.object({ kind: z.literal('create-task') }).strict(),
  z.object({ kind: z.literal('start') }).strict(),
  z
    .object({
      kind: z.literal('submit'),
      artifact: note,
      evidence: note,
      deliverables: z.array(DeliverableSubmissionSchema).max(20).optional()
    })
    .strict(),
  z
    .object({
      kind: z.literal('inspect'),
      submission: VersionSchema.min(1),
      checks: z
        .array(z.object({ criterion, passed: z.boolean(), note }).strict())
        .min(1)
        .max(20)
    })
    .strict(),
  z
    .object({
      kind: z.literal('self-review'),
      messageId: MessageIdSchema,
      dimension: z.enum(['risk', 'decision']),
      grade: z.enum(['needs-improvement', 'meets', 'exceeds', 'insufficient']),
      reason: note
    })
    .strict()
])
const gitOid = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
export const DeliveryReviewUrlSchema = z
  .string()
  .max(2048)
  .url()
  .refine((value) => {
    try {
      const url = new URL(value)
      return (
        url.protocol === 'https:' &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash &&
        /\/(?:pull|pulls|pull-requests|pullrequest|merge_requests)\/[1-9]\d*\/?$/i.test(
          url.pathname
        )
      )
    } catch {
      return false
    }
  })
export const GitDeliverySchema = z
  .object({
    worktreePath: z.string().min(1).max(4096),
    baseSha: gitOid,
    headSha: gitOid,
    snapshotSha: gitOid.nullish(),
    branch: z.string().min(1).max(1024).nullable(),
    hasUncommittedChanges: z.boolean(),
    reviewUrl: DeliveryReviewUrlSchema.optional()
  })
  .strict()
export type GitDelivery = z.infer<typeof GitDeliverySchema>

const reviewDeliverySchema = GitDeliverySchema.extend({
  repositoryUrl: GitRepositorySchema.shape.repositoryUrl.optional()
})
export type ReviewGitDelivery = z.infer<typeof reviewDeliverySchema>

const workEvent = z
  .object({
    revision: VersionSchema.min(1),
    version: VersionSchema.min(1),
    actor: SubjectSchema,
    at: TimestampSchema,
    executionContextVersion: VersionSchema.nullable(),
    gitDelivery: reviewDeliverySchema.nullish(),
    action: WorkActionSchema
  })
  .strict()
export const WorkStateSchema = z
  .object({
    revision: VersionSchema,
    version: VersionSchema,
    stage: WorkStageSchema,
    taskId: z.string().uuid().nullable(),
    criteria: z.array(z.string()).max(20),
    submission: VersionSchema.nullable()
  })
  .strict()
const workPage = WorkStateSchema.extend({
  events: z.array(workEvent).max(50),
  nextBefore: VersionSchema.nullable()
}).strict()
const focus = z.object({ planId: PlanIdSchema }).strict()
export const PlanWorkOperations = {
  connectExecutionAgent: {
    input: focus.extend({ expectedRevision: VersionSchema.min(1) }).strict(),
    output: z
      .object({
        token: z.string().regex(/^[a-f0-9]{64}$/),
        endpoint: z.string(),
        expiresAt: TimestampSchema
      })
      .strict()
  },
  getPlanWork: {
    input: focus
      .extend({
        before: VersionSchema.min(1).optional(),
        includeGitDelivery: z.literal(true).optional(),
        includeDeliverySnapshot: z.literal(true).optional(),
        includeDeliveryRepository: z.literal(true).optional()
      })
      .strict(),
    output: workPage
  },
  updatePlanWork: {
    input: focus
      .extend({
        version: VersionSchema.min(1),
        expectedRevision: VersionSchema,
        requestId: RequestIdSchema,
        action: WorkActionSchema
      })
      .strict(),
    output: z.object({ revision: VersionSchema.min(1) }).strict()
  }
} as const
export type WorkAction = z.infer<typeof WorkActionSchema>
export type WorkStage = z.infer<typeof WorkStageSchema>
