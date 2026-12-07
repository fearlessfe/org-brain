import { z } from 'zod'
import { ContextSourceSchema, ContextVersionSchema } from './context.js'
import { MessageSchema, UsageSchema } from './generation.js'
import { MAX_MESSAGE_IMAGES, MessageImageSchema } from './message-images.js'
import {
  AttemptIdSchema,
  AuthorSchema,
  ConversationIdSchema,
  EntryIdSchema,
  FingerprintSchema,
  PlanIdSchema,
  MessageIdSchema,
  ProjectIdSchema,
  SequenceSchema,
  SnapshotIdSchema,
  SubjectSchema,
  TurnIdSchema,
  VersionSchema
} from './identity.js'

export const ContextMemorySourceSchema = z
  .object({
    subject: SubjectSchema,
    projectId: ProjectIdSchema,
    entryId: EntryIdSchema,
    contextVersion: VersionSchema,
    source: ContextSourceSchema
  })
  .strict()
export const DiscussionMemorySourceSchema = z
  .object({
    kind: z.literal('discussion'),
    subject: SubjectSchema,
    projectId: ProjectIdSchema,
    contextVersion: VersionSchema,
    conversationId: ConversationIdSchema,
    turnId: TurnIdSchema,
    attemptId: AttemptIdSchema,
    messageId: MessageIdSchema,
    author: AuthorSchema,
    start: z.number().int().min(0).max(128_000),
    end: z.number().int().min(1).max(128_000)
  })
  .strict()
  .refine((source) => source.end > source.start)
export const MemorySourceSchema = z.union([ContextMemorySourceSchema, DiscussionMemorySourceSchema])
export const MEMORY_SOURCES_HEADER = 'x-orca-memory-sources'
export const DISCUSSION_MEMORY_CAPABILITY = 'discussion-v1'
export const MemoryRecordSchema = z
  .object({
    recordId: z.string().min(1).max(512),
    text: z.string().min(1).max(48_000),
    sources: z.array(MemorySourceSchema).min(1).max(500)
  })
  .strict()
export const MemoryRecallSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('available'),
      mode: z.enum(['semantic', 'keyword']),
      records: z.array(MemoryRecordSchema).max(100)
    })
    .strict(),
  z
    .object({
      kind: z.literal('degraded'),
      reason: z.enum(['unverified', 'unsupported', 'unavailable', 'timeout', 'invalid-source']),
      records: z.tuple([])
    })
    .strict()
])
export const PlanInputSchema = z
  .object({
    planId: PlanIdSchema,
    version: VersionSchema.min(1),
    markdown: z.string().min(1).max(128_000)
  })
  .strict()
export const ModelInputSchema = z
  .object({
    provider: z.literal('anthropic'),
    model: z.string().min(1).max(200),
    templateVersion: z.string().min(1).max(128),
    system: z.string().min(1),
    messages: z
      .array(
        z
          .object({
            role: z.enum(['user', 'assistant']),
            content: z.string().min(1),
            images: z.array(MessageImageSchema).min(1).max(MAX_MESSAGE_IMAGES).optional()
          })
          .strict()
      )
      .min(1),
    maxOutputTokens: SequenceSchema.min(1)
  })
  .strict()
export const SnapshotSchema = z
  .object({
    id: SnapshotIdSchema,
    subject: SubjectSchema,
    projectId: ProjectIdSchema,
    attemptId: AttemptIdSchema,
    context: ContextVersionSchema,
    memory: MemoryRecallSchema,
    history: z.array(MessageSchema),
    currentMessage: MessageSchema,
    plan: PlanInputSchema.nullable(),
    input: ModelInputSchema,
    inputFingerprint: FingerprintSchema,
    budget: z
      .object({
        inputTokens: SequenceSchema.min(1),
        contextTokens: SequenceSchema.min(1),
        countedInputTokens: SequenceSchema,
        counterVersion: z.string().min(1)
      })
      .strict()
  })
  .strict()
export const PlanVersionSchema = PlanInputSchema.extend({
  projectId: ProjectIdSchema,
  snapshotId: SnapshotIdSchema,
  attemptId: AttemptIdSchema,
  contextVersion: VersionSchema,
  usage: UsageSchema
}).strict()
export type MemorySource = z.infer<typeof MemorySourceSchema>
export type DiscussionMemorySource = z.infer<typeof DiscussionMemorySourceSchema>
export type MemoryRecord = z.infer<typeof MemoryRecordSchema>
export type MemoryRecall = z.infer<typeof MemoryRecallSchema>
export type ModelInput = z.infer<typeof ModelInputSchema>
export type Snapshot = z.infer<typeof SnapshotSchema>
export type PlanVersion = z.infer<typeof PlanVersionSchema>
