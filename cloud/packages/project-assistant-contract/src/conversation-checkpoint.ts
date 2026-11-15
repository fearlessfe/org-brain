import { z } from 'zod'
import { ConversationIdSchema, MessageIdSchema } from './identity.js'
const CheckpointCitationSchema = z
  .object({ messageId: MessageIdSchema, quote: z.string().min(1).max(512) })
  .strict()
const CheckpointItemSchema = z
  .object({
    text: z.string().min(1).max(600),
    sources: z.array(CheckpointCitationSchema).min(1).max(4)
  })
  .strict()
export const ConversationCheckpointContentSchema = z
  .object({
    goal: z.array(CheckpointItemSchema).max(4),
    progress: z.array(CheckpointItemSchema).max(8),
    next: z.array(CheckpointItemSchema).max(6),
    open: z.array(CheckpointItemSchema).max(6),
    facts: z.array(CheckpointCitationSchema).max(16)
  })
  .strict()
export const ConversationCheckpointSchema = z
  .object({
    kind: z.literal('conversation-checkpoint'),
    version: z.literal(1),
    id: z.string().uuid(),
    conversationId: ConversationIdSchema,
    revision: z.number().int().positive().safe(),
    epoch: z.coerce.number().int().nonnegative(),
    cursor: z.coerce.number().int().nonnegative(),
    coveredTurns: z.number().int().nonnegative().safe(),
    throughSequence: z.number().int().nonnegative().safe(),
    content: ConversationCheckpointContentSchema
  })
  .strict()
export type ConversationCheckpoint = z.infer<typeof ConversationCheckpointSchema>
