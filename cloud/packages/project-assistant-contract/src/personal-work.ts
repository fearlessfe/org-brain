import { z } from 'zod'
import {
  ConversationIdSchema,
  FingerprintSchema,
  PlanIdSchema,
  ProjectIdSchema,
  SequenceSchema,
  TimestampSchema,
  VersionSchema
} from './identity.js'
import { PageCursorSchema, ProjectSchema, TitleSchema } from './project.js'

export const PersonalWorkItemSchema = z
  .object({
    itemKey: FingerprintSchema,
    group: z.literal('action'),
    kind: z.enum(['inspect-submission', 'rework']),
    project: ProjectSchema.pick({ id: true, name: true }),
    target: z
      .object({
        planId: PlanIdSchema,
        version: VersionSchema.min(1),
        submission: VersionSchema.min(1),
        conversationId: ConversationIdSchema
      })
      .strict(),
    title: TitleSchema,
    currentVersion: VersionSchema.min(1),
    enteredAt: TimestampSchema
  })
  .strict()
export type PersonalWorkItem = z.infer<typeof PersonalWorkItemSchema>

export const PersonalWorkOperations = {
  listMyWork: {
    input: z
      .object({
        projectId: ProjectIdSchema.optional(),
        cursor: PageCursorSchema.optional(),
        limit: z.number().int().min(1).max(50).optional(),
        countOnly: z.boolean().optional()
      })
      .strict(),
    output: z
      .object({
        serverTime: TimestampSchema,
        badgeCount: SequenceSchema,
        total: SequenceSchema,
        items: z.array(PersonalWorkItemSchema).max(50),
        nextCursor: PageCursorSchema.nullable()
      })
      .strict()
  },
  resolveWorkTarget: {
    input: z.object({ itemKey: FingerprintSchema }).strict(),
    output: z.object({ item: PersonalWorkItemSchema, project: ProjectSchema }).strict()
  }
} as const
