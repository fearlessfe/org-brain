import type { ConversationId, Identity } from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import {
  MessageRowSchema,
  historyMessageColumns,
  historyMessageJoins
} from '../project-domain/domain-rows.js'
import { requireConversation } from '../project-domain/project-access.js'
import { fail } from '../project-domain/domain-error.js'
import { CheckpointSchema, CompletionEventSchema } from './checkpoint-contract.js'

export type HistoryAccess = {
  client: PoolClient
  identity: Identity
  conversationId: ConversationId
}
export async function longConversationEnabled(input: HistoryAccess) {
  const { project } = await requireConversation(input)
  const result = await input.client.query(
    'SELECT 1 FROM project_assistant.long_conversation_workspaces WHERE project_id=$1 AND enabled',
    [project.id]
  )
  return result.rows.length === 1
}

export async function readCheckpoint(input: HistoryAccess & { id?: string }) {
  await requireConversation(input)
  const result = await input.client.query<Record<string, unknown>>(
    `SELECT c.payload FROM project_assistant.conversation_checkpoint_state s
     JOIN project_assistant.conversation_checkpoints c ON c.conversation_id=s.conversation_id AND c.epoch=s.epoch
     WHERE s.conversation_id=$1 AND c.id=COALESCE($2::uuid,s.checkpoint_id)`,
    [input.conversationId, input.id ?? null]
  )
  return result.rows[0] ? CheckpointSchema.parse(result.rows[0].payload) : null
}

export async function readCompletionEvents(
  input: HistoryAccess & {
    after: number
    through?: number
    direction?: 'latest'
    beforeSequence?: number
    historyAsOfSequence?: number
    limit: number
  }
) {
  await requireConversation(input)
  const limit = z.number().int().min(1).max(101).parse(input.limit)
  const rows = await input.client.query<Record<string, unknown>>(
    `SELECT e.id,e.attempt_id AS "attemptId",e.user_message_id,e.assistant_message_id
     FROM project_assistant.conversation_completion_events e
     JOIN project_assistant.turns t ON t.id=e.turn_id AND t.current_attempt_id=e.attempt_id
     JOIN project_assistant.generation_attempts a ON a.id=e.attempt_id AND a.state->>'kind'='completed'
     JOIN project_assistant.messages u ON u.id=e.user_message_id
     JOIN project_assistant.messages answer ON answer.id=e.assistant_message_id
     WHERE e.conversation_id=$1 AND e.id>$2 AND e.valid
       AND ($3::bigint IS NULL OR (u.sequence<$3 AND answer.sequence<$3))
       AND ($5::bigint IS NULL OR e.id<=$5)
       AND NOT EXISTS (SELECT 1 FROM project_assistant.withdrawn_messages w WHERE w.message_id IN (u.id,answer.id))
     ORDER BY e.id ${input.direction === 'latest' ? 'DESC' : 'ASC'} LIMIT $4`,
    [input.conversationId, input.after, input.beforeSequence ?? null, limit, input.through ?? null]
  )
  const references = rows.rows.map((row) =>
    z
      .object({
        id: z.coerce.number(),
        attemptId: z.string().uuid(),
        user_message_id: z.string().uuid(),
        assistant_message_id: z.string().uuid()
      })
      .parse(row)
  )
  const messages = await input.client.query<Record<string, unknown>>(
    `SELECT ${historyMessageColumns} FROM project_assistant.messages m
       JOIN project_assistant.conversation_participants cp ON cp.id=m.participant_id
       ${historyMessageJoins('$2')}
       WHERE m.id=ANY($1::uuid[]) ORDER BY m.sequence`,
    [
      references.flatMap((row) => [row.user_message_id, row.assistant_message_id]),
      input.historyAsOfSequence ?? null
    ]
  )
  const byId = new Map<string, ReturnType<typeof MessageRowSchema.parse>>(
    messages.rows.map((row) => {
      const parsed = MessageRowSchema.parse(row)
      return [parsed.id, parsed]
    })
  )
  return references.map((row) => {
    const event = CompletionEventSchema.parse({
      ...row,
      messages: [byId.get(row.user_message_id), byId.get(row.assistant_message_id)]
    })
    if (event.messages[0].author.kind !== 'user' || event.messages[1].author.kind !== 'assistant')
      fail('invalid-input')
    return event
  })
}

export async function readConversationContinuation(
  input: HistoryAccess & { beforeSequence: number; checkpointId?: string | null }
) {
  const checkpoint =
    input.checkpointId === null ? null : await readCheckpoint({ ...input, id: input.checkpointId })
  if (input.checkpointId && !checkpoint) fail('invalid-input')
  const events = await readCompletionEvents({
    ...input,
    beforeSequence: undefined,
    historyAsOfSequence: input.beforeSequence,
    after: checkpoint?.cursor ?? 0,
    limit: 101
  })
  const recent = checkpoint
    ? await readCompletionEvents({
        ...input,
        beforeSequence: undefined,
        historyAsOfSequence: input.beforeSequence,
        after: 0,
        through: checkpoint.cursor,
        direction: 'latest',
        limit: 2
      })
    : []
  return {
    checkpoint,
    coveredTailTurnIds: recent.toReversed().map((event) => event.messages[0].turnId),
    history: [
      ...new Map([...recent, ...events.slice(0, 100)].map((event) => [event.id, event])).values()
    ]
      .sort((a, b) => a.messages[0].sequence - b.messages[0].sequence)
      .flatMap((event) => event.messages),
    hasMore: events.length > 100
  }
}
