import { z } from 'zod'
import {
  AttemptIdSchema,
  ConversationIdSchema,
  FingerprintSchema,
  PlanIdSchema,
  ProjectIdSchema,
  RequestIdSchema,
  SequenceSchema,
  SubjectSchema,
  TimestampSchema,
  TurnIdSchema,
  VersionSchema
} from './identity.js'
import { PageCursorSchema, ProjectSchema, TitleSchema } from './project.js'

export const WORK_ACTIVITY_HEADER = 'x-orca-work-activity'
export const WorkGroupSchema = z.enum(['action', 'attention', 'following', 'later'])
export type WorkGroup = z.infer<typeof WorkGroupSchema>

const item = z
  .object({
    itemKey: FingerprintSchema,
    group: WorkGroupSchema,
    project: ProjectSchema.pick({ id: true, name: true }),
    enteredAt: TimestampSchema,
    stateRevision: SequenceSchema.optional(),
    seenAt: TimestampSchema.optional(),
    snoozedUntil: TimestampSchema.optional(),
    risk: z
      .enum(['execution-failed', 'unverified', 'recovering', 'long-wait', 'returned-twice'])
      .optional(),
    lastVerifiedAt: TimestampSchema.optional(),
    repeatedChecks: z.array(z.number().int().min(1).max(20)).max(20).optional()
  })
  .strict()
const planTarget = z
  .object({
    planId: PlanIdSchema,
    version: VersionSchema.min(1),
    conversationId: ConversationIdSchema
  })
  .strict()
const plan = item.extend({ title: TitleSchema, currentVersion: VersionSchema.min(1) })
const submission = plan.extend({
  kind: z.enum(['inspect-submission', 'rework']),
  target: planTarget.extend({ submission: VersionSchema.min(1) })
})
const task = plan.extend({
  kind: z.enum(['create-task', 'start', 'in-progress', 'review-plan', 'check-version']),
  target: planTarget.extend({ submission: z.never().optional() })
})
const dispatch = item.extend({
  kind: z.enum([
    'awaiting-confirmation',
    'awaiting-input',
    'awaiting-approval',
    'recovery-pending'
  ]),
  title: TitleSchema,
  target: z.object({ conversationId: ConversationIdSchema, dispatchId: z.string().uuid() }).strict()
})
const request = item.extend({
  kind: z.enum(['question', 'credential']),
  expiresAt: TimestampSchema,
  target: z
    .object({
      conversationId: ConversationIdSchema,
      turnId: TurnIdSchema,
      attemptId: AttemptIdSchema,
      requestId: z.string().uuid()
    })
    .strict()
})
export const PersonalWorkItemSchema = z.discriminatedUnion('kind', [
  submission,
  task,
  dispatch,
  request
])
export type PersonalWorkItem = z.infer<typeof PersonalWorkItemSchema>
export type PlanWorkItem = Extract<PersonalWorkItem, { currentVersion: number }>

export const PersonalWorkOperations = {
  listMyWork: {
    input: z
      .object({
        projectId: ProjectIdSchema.optional(),
        group: WorkGroupSchema.optional(),
        cursor: PageCursorSchema.optional(),
        limit: z.number().int().min(1).max(50).optional(),
        countOnly: z.boolean().optional()
      })
      .strict(),
    output: z
      .object({
        serverTime: TimestampSchema,
        badgeCount: SequenceSchema,
        hasRisk: z.boolean().optional(),
        total: SequenceSchema,
        counts: z
          .object({
            action: SequenceSchema,
            attention: SequenceSchema,
            following: SequenceSchema,
            later: SequenceSchema
          })
          .strict()
          .optional(),
        items: z.array(PersonalWorkItemSchema).max(50),
        nextCursor: PageCursorSchema.nullable()
      })
      .strict()
  },
  resolveWorkTarget: {
    input: z.object({ itemKey: FingerprintSchema }).strict(),
    output: z.object({ item: PersonalWorkItemSchema, project: ProjectSchema }).strict()
  },
  updateMyWork: {
    input: z
      .object({
        itemKey: FingerprintSchema,
        expectedRevision: SequenceSchema,
        action: z.discriminatedUnion('kind', [
          z.object({ kind: z.literal('seen') }).strict(),
          z.object({ kind: z.literal('snooze'), until: TimestampSchema }).strict(),
          z.object({ kind: z.literal('restore') }).strict()
        ])
      })
      .strict(),
    output: z.object({ revision: SequenceSchema }).strict()
  },
  planReviewRequest: {
    input: z
      .object({
        planId: PlanIdSchema,
        version: VersionSchema.min(1),
        action: z.discriminatedUnion('kind', [
          z.object({ kind: z.literal('status') }).strict(),
          z
            .object({
              kind: z.literal('request'),
              requestId: RequestIdSchema,
              expectedRevision: SequenceSchema,
              reviewer: SubjectSchema
            })
            .strict(),
          z
            .object({
              kind: z.literal('withdraw'),
              requestId: RequestIdSchema,
              invitationId: z.string().uuid()
            })
            .strict()
        ])
      })
      .strict(),
    output: z.object({ invitationId: z.string().uuid().nullable() }).strict()
  }
} as const
