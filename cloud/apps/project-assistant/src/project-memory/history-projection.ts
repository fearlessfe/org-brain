import type { Identity, ConversationId } from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import type { MemoryBackend } from '../ports/memory.js'
import { requireConversation } from '../project-domain/project-access.js'
import { DiscussionMessageSchema, discussionMemoryRecords } from './discussion-memory-records.js'

export async function prepareHistoryProjection(input: {
  client: PoolClient
  identity: Identity
  conversationId: ConversationId
  fitsWrite: MemoryBackend['fitsWrite']
}) {
  const { project } = await requireConversation(input)
  const enabled = await input.client.query(
    'SELECT 1 FROM project_assistant.long_conversation_workspaces WHERE project_id=$1 AND enabled',
    [project.id]
  )
  if (!enabled.rows.length) return
  await input.client.query(
    'INSERT INTO project_assistant.discussion_history_projection(conversation_id) VALUES($1) ON CONFLICT DO NOTHING',
    [input.conversationId]
  )
  const page = await input.client.query<Record<string, unknown>>(
    `SELECT e.id,e.attempt_id FROM project_assistant.conversation_completion_events e
     JOIN project_assistant.discussion_history_projection p ON p.conversation_id=e.conversation_id
     WHERE e.conversation_id=$1 AND e.id>p.cursor ORDER BY e.id LIMIT 10`,
    [input.conversationId]
  )
  const events = z
    .array(z.object({ id: z.coerce.number(), attempt_id: z.string().uuid() }))
    .parse(page.rows)
  for (const event of events) {
    const messages = await input.client.query<Record<string, unknown>>(
      `SELECT d.attempt_id AS "attemptId",d.message_id AS "messageId",d.conversation_id AS "conversationId",
       d.turn_id AS "turnId",d.text,d.author,d.context_version AS version FROM project_assistant.memory_discussion_messages d
       JOIN project_assistant.conversation_completion_events e ON e.attempt_id=d.attempt_id AND e.valid
       WHERE e.id=$1 AND NOT EXISTS(SELECT 1 FROM project_assistant.withdrawn_messages w
         WHERE w.message_id IN(e.user_message_id,e.assistant_message_id))`,
      [event.id]
    )
    for (const raw of messages.rows) {
      const message = DiscussionMessageSchema.parse(raw)
      const { version } = z.object({ version: z.coerce.number().int().nonnegative() }).parse(raw)
      for (const record of discussionMemoryRecords({
        scope: { subject: project.owner, projectId: project.id },
        version,
        message,
        fitsWrite: input.fitsWrite
      })) {
        const source = record.sources[0]
        await input.client.query(
          `INSERT INTO project_assistant.memory_history_bindings(id,project_id,subject,context_version,source_event_id,message_id,start_offset,record)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
          [
            record.recordId,
            project.id,
            project.owner,
            version,
            event.id,
            message.messageId,
            source.start,
            JSON.stringify(record)
          ]
        )
      }
    }
  }
  const last = events.at(-1)
  if (last)
    await input.client.query(
      'UPDATE project_assistant.discussion_history_projection SET cursor=$2 WHERE conversation_id=$1',
      [input.conversationId, last.id]
    )
}
