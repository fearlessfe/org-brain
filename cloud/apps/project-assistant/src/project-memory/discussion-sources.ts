import type {
  ContextVersion,
  MemoryRecord,
  DiscussionMemorySource,
  Subject
} from '@orca-cloud/project-assistant-contract'
import { requireConversation } from '../project-domain/project-access.js'
import type { MemoryTransaction } from './memory-source-state.js'
import type { MemoryBackend } from '../ports/memory.js'
import { DiscussionMessageSchema, discussionMemoryRecords } from './discussion-memory-records.js'

const columns = `attempt_id AS "attemptId",message_id AS "messageId",
  conversation_id AS "conversationId",turn_id AS "turnId",text,author`

export async function hasUnindexedDiscussion(
  input: MemoryTransaction & { version: number; sourceSubject?: Subject }
) {
  const result = await input.client.query(
    `SELECT 1 FROM project_assistant.memory_discussion_messages d
     WHERE d.project_id=$1 AND d.context_version=$3 AND NOT EXISTS
       (SELECT 1 FROM project_assistant.memory_bindings b WHERE b.project_id=$1 AND b.subject=$2
        AND b.context_version=$3 AND b.discussion_attempt_id=d.attempt_id) LIMIT 1`,
    [input.projectId, input.sourceSubject ?? input.identity.subject, input.version]
  )
  return result.rows.length > 0
}

export async function prepareDiscussionSources(
  input: MemoryTransaction & { context: ContextVersion; fitsWrite: MemoryBackend['fitsWrite'] }
) {
  const rows = await input.client.query<Record<string, unknown>>(
    `SELECT ${columns} FROM project_assistant.memory_discussion_messages
     WHERE project_id=$1 AND context_version=$3 AND attempt_id IN
       (SELECT d.attempt_id FROM project_assistant.memory_discussion_messages d
        WHERE d.project_id=$1 AND d.context_version=$3 AND NOT EXISTS
          (SELECT 1 FROM project_assistant.memory_bindings b WHERE b.project_id=$1 AND b.subject=$2
           AND b.context_version=$3 AND b.discussion_attempt_id=d.attempt_id)
        GROUP BY d.attempt_id ORDER BY d.attempt_id LIMIT 10)
     ORDER BY attempt_id,sequence`,
    [input.projectId, input.identity.subject, input.context.version]
  )
  for (const message of rows.rows.map((row) => DiscussionMessageSchema.parse(row))) {
    for (const record of discussionMemoryRecords({
      scope: { subject: input.identity.subject, projectId: input.projectId },
      version: input.context.version,
      message,
      fitsWrite: input.fitsWrite
    })) {
      const source = record.sources[0]
      await input.client.query(
        `INSERT INTO project_assistant.memory_bindings
         (id,project_id,subject,context_version,discussion_message_id,discussion_attempt_id,discussion_start,record)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
        [
          record.recordId,
          input.projectId,
          input.identity.subject,
          input.context.version,
          message.messageId,
          message.attemptId,
          source.start,
          JSON.stringify(record)
        ]
      )
    }
  }
}

export async function verifyDiscussionSource(
  input: MemoryTransaction & {
    source: DiscussionMemorySource
    text: string
    version: number
    sourceSubject?: Subject
  }
) {
  const { source } = input
  if (
    source.subject !== (input.sourceSubject ?? input.identity.subject) ||
    source.projectId !== input.projectId ||
    source.contextVersion !== input.version
  )
    return false
  await requireConversation({ ...input, conversationId: source.conversationId })
  const rows = await input.client.query<Record<string, unknown>>(
    `SELECT ${columns} FROM project_assistant.memory_discussion_messages
     WHERE project_id=$1 AND context_version=$2 AND message_id=$3 AND attempt_id=$4`,
    [input.projectId, input.version, source.messageId, source.attemptId]
  )
  if (rows.rows.length !== 1) return false
  const message = DiscussionMessageSchema.parse(rows.rows[0])
  return (
    message.conversationId === source.conversationId &&
    message.turnId === source.turnId &&
    JSON.stringify(message.author) === JSON.stringify(source.author) &&
    source.end <= message.text.length &&
    message.text.slice(source.start, source.end) === input.text
  )
}

export async function verifyDiscussionRecords(
  input: MemoryTransaction & { records: MemoryRecord[]; version: number; sourceSubject?: Subject }
) {
  for (const record of input.records) {
    for (const source of record.sources) {
      if (
        'kind' in source &&
        !(await verifyDiscussionSource({ ...input, source, text: record.text }))
      )
        return false
    }
  }
  return true
}
