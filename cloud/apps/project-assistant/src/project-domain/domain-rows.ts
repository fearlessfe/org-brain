import {
  ConversationSchema,
  MessageSchema,
  ProjectSchema
} from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'

export const PositionedProjectSchema = ProjectSchema.extend({
  position: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER)
})
export const PositionedConversationSchema = ConversationSchema.extend({
  position: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER)
})
export const ProjectRowsSchema = z.array(PositionedProjectSchema)
export const ConversationRowsSchema = z.array(PositionedConversationSchema)
export const MessageRowSchema = z.preprocess((value) => {
  if (typeof value === 'object' && value !== null && 'images' in value && value.images === null) {
    const { images: _, ...rest } = value as Record<string, unknown>
    return rest
  }
  return value
}, MessageSchema)
export const MessageRowsSchema = z.array(MessageRowSchema)
export const MaximumPositionSchema = z.object({
  maximum: z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
})

export const projectColumns = `p.id, p.owner_subject AS owner, p.name, p.description, p.checkout, p.status,
  p.revision::float8 AS revision, p.context_version::float8 AS "contextVersion",
  to_char(p.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt", p.position`
export const conversationColumns = `c.id, c.project_id AS "projectId", c.title,
  c.thread_id AS "threadId", c.resource_id AS "resourceId",
  to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt", c.position`
export const messageColumns = `m.id, m.conversation_id AS "conversationId", m.turn_id AS "turnId",
  CASE WHEN cp.kind = 'user' THEN jsonb_build_object('kind', 'user', 'subject', cp.subject)
  ELSE jsonb_build_object('kind', 'assistant', 'assistantId', cp.assistant_id) END AS author,
  m.text, (
    SELECT jsonb_agg(
      jsonb_build_object('id', mi.id, 'mediaType', mi.media_type, 'byteSize', mi.byte_size)
      ORDER BY mi.position
    )
    FROM project_assistant.message_images mi
    WHERE mi.message_id = m.id
  ) AS images,
  m.sequence::float8 AS sequence,
  to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"`
