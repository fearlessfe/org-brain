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
const messageIdentityColumns = `m.id, m.conversation_id AS "conversationId", m.turn_id AS "turnId",
  CASE WHEN cp.kind = 'user' THEN jsonb_build_object('kind', 'user', 'subject', cp.subject)
  ELSE jsonb_build_object('kind', 'assistant', 'assistantId', cp.assistant_id) END AS author`
const messageImages = `(
    SELECT jsonb_agg(
      jsonb_build_object('id', mi.id, 'mediaType', mi.media_type, 'byteSize', mi.byte_size)
      ORDER BY mi.position
    )
    FROM project_assistant.message_images mi
    WHERE mi.message_id = m.id
  )`
const messageOrderColumns = `m.sequence::float8 AS sequence,
  to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"`

export const messageColumns = `${messageIdentityColumns}, m.text, ${messageImages} AS images, ${messageOrderColumns}`

// Project memory sees only a short task label and the dispatch event known at the next turn.
export const historyMessageColumns = `${messageIdentityColumns},
  CASE WHEN ht.room_cli IS NULL THEN m.text
    WHEN cp.kind = 'user' THEN 'Local agent ' || COALESCE(d.preferred_agent, ht.room_cli #>> '{stages,0,agent}', 'auto')
      || ' — ' || COALESCE(left(split_part(d.task_title, E'\\n', 1), 100), 'Local task')
    ELSE 'Local dispatch: ' || COALESCE(event.state, 'unknown')
  END AS text,
  CASE WHEN ht.room_cli IS NULL THEN ${messageImages} END AS images,
  ${messageOrderColumns}`

export function historyMessageJoins(beforeSequence: '$2' | '$3') {
  return `JOIN project_assistant.turns ht ON ht.id=m.turn_id
    LEFT JOIN project_assistant.local_agent_dispatches d
      ON ht.room_cli IS NOT NULL AND d.turn_id=ht.id AND d.generation_attempt_id=ht.current_attempt_id
      AND d.tool_call_id='room-cli-compat:' || ht.current_attempt_id::text
    LEFT JOIN LATERAL (
      SELECT CASE WHEN a.action='reconciled' THEN COALESCE(a.details->>'outcome', a.details->>'localState')
                  ELSE a.action END AS state
      FROM project_assistant.local_dispatch_audit_events a
      WHERE a.dispatch_id=d.id AND a.action NOT IN ('shared','stop-acked','follow-up-proposed')
        AND a.created_at <= COALESCE((SELECT cutoff.created_at FROM project_assistant.messages cutoff
          WHERE cutoff.conversation_id=m.conversation_id AND cutoff.sequence=${beforeSequence}), statement_timestamp())
      ORDER BY a.created_at DESC, a.id DESC LIMIT 1
    ) event ON true`
}
