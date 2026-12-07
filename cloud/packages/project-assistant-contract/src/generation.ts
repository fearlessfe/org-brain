import { z } from 'zod'
import { MAX_MESSAGE_IMAGES, MessageImageSchema } from './message-images.js'
import { ResponsePartsSchema } from './response-parts.js'
import {
  AttemptIdSchema,
  AuthorSchema,
  ConversationIdSchema,
  FingerprintSchema,
  MessageIdSchema,
  PlanIdSchema,
  RequestIdSchema,
  SequenceSchema,
  SnapshotIdSchema,
  SubjectSchema,
  TimestampSchema,
  TurnIdSchema,
  VersionSchema
} from './identity.js'
import { ApiErrorSchema } from './protocol.js'

export const TurnModeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('chat') }).strict(),
  z.object({ kind: z.literal('new-plan'), title: z.string().trim().min(1).max(200) }).strict(),
  z
    .object({
      kind: z.literal('revise-plan'),
      planId: PlanIdSchema,
      expectedPlanVersion: VersionSchema.min(1)
    })
    .strict()
])
export const GenerationStateSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('queued') }).strict(),
  z.object({ kind: z.literal('extracting') }).strict(),
  z
    .object({
      kind: z.literal('streaming'),
      snapshotId: SnapshotIdSchema,
      checkpoint: SequenceSchema
    })
    .strict(),
  z.object({ kind: z.literal('completed'), messageId: MessageIdSchema }).strict(),
  z
    .object({
      kind: z.literal('interrupted'),
      checkpoint: SequenceSchema,
      reason: z.enum(['lease-expired', 'provider-disconnected', 'service-restarted'])
    })
    .strict(),
  z.object({ kind: z.literal('cancelled'), checkpoint: SequenceSchema }).strict(),
  z.object({ kind: z.literal('failed'), error: ApiErrorSchema }).strict()
])
export const UsageSchema = z
  .object({ inputTokens: SequenceSchema, outputTokens: SequenceSchema })
  .strict()
export const AttemptSchema = z
  .object({
    id: AttemptIdSchema,
    turnId: TurnIdSchema,
    number: VersionSchema.min(1),
    state: GenerationStateSchema,
    usage: UsageSchema.nullable()
  })
  .strict()
export const TurnSchema = z
  .object({
    id: TurnIdSchema,
    conversationId: ConversationIdSchema,
    messageId: MessageIdSchema,
    requestedBy: SubjectSchema,
    requestId: RequestIdSchema,
    inputFingerprint: FingerprintSchema,
    mode: TurnModeSchema,
    attempt: AttemptSchema
  })
  .strict()
export const MessageSchema = z
  .object({
    id: MessageIdSchema,
    conversationId: ConversationIdSchema,
    turnId: TurnIdSchema,
    author: AuthorSchema,
    text: z.string().max(128_000),
    images: z.array(MessageImageSchema).min(1).max(MAX_MESSAGE_IMAGES).optional(),
    parts: ResponsePartsSchema.optional(),
    sequence: SequenceSchema.min(1),
    createdAt: TimestampSchema
  })
  .strict()
export const EventCursorSchema = z
  .object({ turnId: TurnIdSchema, sequence: SequenceSchema })
  .strict()
export const SseEventIdSchema = z
  .string()
  .regex(/^[^:]+:(0|[1-9]\d*)$/)
  .transform((value) => {
    const [turnId, sequence] = value.split(':')
    return { turnId, sequence: Number(sequence) }
  })
  .pipe(EventCursorSchema)

export function formatSseEventId(cursor: z.infer<typeof EventCursorSchema>): string {
  const parsed = EventCursorSchema.parse(cursor)
  return `${parsed.turnId}:${parsed.sequence}`
}
export const TurnEventSchema = z
  .object({
    contractVersion: z.literal(1),
    turnId: TurnIdSchema,
    attemptId: AttemptIdSchema,
    sequence: SequenceSchema.min(1),
    event: z.discriminatedUnion('kind', [
      z
        .object({
          kind: z.literal('checkpoint'),
          text: z.string().max(128_000),
          parts: ResponsePartsSchema.optional(),
          state: GenerationStateSchema
        })
        .strict(),
      z.object({ kind: z.literal('context-saved'), version: VersionSchema.min(1) }).strict(),
      z.object({ kind: z.literal('state'), state: GenerationStateSchema }).strict()
    ])
  })
  .strict()
export type TurnMode = z.infer<typeof TurnModeSchema>
export type Turn = z.infer<typeof TurnSchema>
export type Message = z.infer<typeof MessageSchema>
export type TurnEvent = z.infer<typeof TurnEventSchema>
export type Usage = z.infer<typeof UsageSchema>
export type GenerationState = z.infer<typeof GenerationStateSchema>
export type Attempt = z.infer<typeof AttemptSchema>
export type EventCursor = z.infer<typeof EventCursorSchema>
