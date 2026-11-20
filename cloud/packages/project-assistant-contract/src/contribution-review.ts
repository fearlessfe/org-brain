import { z } from 'zod'
import {
  ConversationIdSchema,
  MessageIdSchema,
  PlanIdSchema,
  ProjectIdSchema,
  RequestIdSchema,
  SubjectSchema,
  TimestampSchema,
  VersionSchema
} from './identity.js'

const scope = z.object({ projectId: ProjectIdSchema, planId: PlanIdSchema }).strict()
const reason = z.string().trim().min(1).max(4000)
const score = z.enum(['needs-improvement', 'meets', 'exceeds', 'insufficient'])
const dimension = z.enum(['risk', 'decision', 'delivery', 'inspection'])
const source = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('message'), messageId: MessageIdSchema }).strict(),
  z.object({ kind: z.literal('work'), revision: VersionSchema.min(1) }).strict()
])
const reviewId = z.string().uuid()
const action = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('add-member'), subject: SubjectSchema }).strict(),
  z.object({ kind: z.literal('revoke-member'), subject: SubjectSchema }).strict(),
  z
    .object({ kind: z.literal('assign'), executor: SubjectSchema, reviewer: SubjectSchema })
    .strict(),
  z
    .object({
      kind: z.literal('rate'),
      source,
      version: VersionSchema.min(1),
      dimension,
      grade: score,
      reason
    })
    .strict(),
  z
    .object({
      kind: z.literal('dispute'),
      reviewId,
      expectedRevision: VersionSchema.min(1),
      reason
    })
    .strict(),
  z
    .object({
      kind: z.literal('resolve'),
      reviewId,
      expectedRevision: VersionSchema.min(1),
      grade: score.nullable(),
      reason
    })
    .strict()
])
const state = z.enum(['published', 'disputed', 'withdrawn'])
const history = z
  .object({
    revision: VersionSchema.min(1),
    actor: SubjectSchema,
    kind: z.enum(['rate', 'dispute', 'resolve']),
    grade: score.nullable(),
    reason,
    at: TimestampSchema
  })
  .strict()
const review = z
  .object({
    id: reviewId,
    position: VersionSchema.min(1),
    version: VersionSchema.min(1),
    source,
    dimension,
    subject: SubjectSchema,
    evaluator: SubjectSchema,
    self: z.boolean(),
    revision: VersionSchema.min(1),
    status: state,
    grade: score.nullable(),
    reason,
    at: TimestampSchema
  })
  .strict()

export const ContributionReviewOperations = {
  shareProjectRoom: {
    input: z
      .object({
        projectId: ProjectIdSchema,
        conversationId: ConversationIdSchema,
        subject: SubjectSchema,
        requestId: RequestIdSchema
      })
      .strict(),
    output: z.object({ ok: z.literal(true) }).strict()
  },
  getContributionReview: {
    input: scope
      .extend({ before: VersionSchema.min(1).optional(), version: VersionSchema.min(1).optional() })
      .strict(),
    output: z
      .object({
        roomId: ConversationIdSchema,
        evidenceRoomId: ConversationIdSchema.optional(),
        automatedSubmissions: z.array(VersionSchema.min(1)),
        members: z.array(SubjectSchema),
        owner: SubjectSchema,
        executor: SubjectSchema,
        reviewer: SubjectSchema,
        reviews: z.array(review),
        nextBefore: VersionSchema.nullable(),
        summary: z.array(
          z
            .object({
              subject: SubjectSchema,
              dimension,
              grade: score,
              self: z.boolean(),
              count: VersionSchema.min(1)
            })
            .strict()
        )
      })
      .strict()
  },
  updateContributionReview: {
    input: scope.extend({ requestId: RequestIdSchema, action }).strict(),
    output: z.object({ ok: z.literal(true) }).strict()
  },
  listContributionHistory: {
    input: scope.extend({ reviewId, before: VersionSchema.min(1).optional() }).strict(),
    output: z.object({ history: z.array(history), nextBefore: VersionSchema.nullable() }).strict()
  }
} as const

export type ContributionAction = z.infer<typeof action>
export type ContributionSource = z.infer<typeof source>
export type ContributionRow = z.infer<typeof review>
