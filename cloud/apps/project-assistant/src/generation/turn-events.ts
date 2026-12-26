import {
  TurnEventSchema,
  WatchTurnSchema,
  type Identity,
  type ConversationId
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { fail, parseCommand } from '../project-domain/domain-error.js'
import {
  MessageRowsSchema,
  historyMessageColumns,
  historyMessageJoins
} from '../project-domain/domain-rows.js'
import { requireConversation } from '../project-domain/project-access.js'
import { authorizeTurn, isActive } from './generation-records.js'

export async function readTurnEvents(
  client: PoolClient,
  identity: Identity,
  raw: z.input<typeof WatchTurnSchema>
) {
  const input = parseCommand(WatchTurnSchema, raw)
  const { record } = await authorizeTurn({ client, identity, turnId: input.turnId })
  const after = input.after?.sequence ?? 0
  const bounds = z
    .object({ maximum: z.coerce.number(), minimum: z.coerce.number() })
    .parse(
      (
        await client.query<Record<string, unknown>>(
          'SELECT COALESCE(MAX(sequence),0) AS maximum,COALESCE(MIN(sequence),1) AS minimum FROM project_assistant.turn_events WHERE turn_id=$1',
          [input.turnId]
        )
      ).rows[0]
    )
  if (after > bounds.maximum || after < bounds.minimum - 1) fail('cursor-expired')
  const events = z.array(TurnEventSchema).parse(
    (
      await client.query<Record<string, unknown>>(
        `SELECT 1 AS "contractVersion",turn_id AS "turnId",attempt_id AS "attemptId",sequence::float8 AS sequence,event
     FROM project_assistant.turn_events WHERE turn_id=$1 AND sequence>$2 ORDER BY sequence LIMIT 100`,
        [input.turnId, after]
      )
    ).rows
  )
  return {
    events,
    terminal: !isActive(record.turn.attempt.state),
    hasMore: (events.at(-1)?.sequence ?? after) < bounds.maximum
  }
}
export async function readCompletedTurns(input: {
  client: PoolClient
  identity: Identity
  conversationId: ConversationId
  contextVersion: number
  beforeSequence: number
  limit: number
}) {
  await requireConversation(input)
  const limit = z.number().int().min(1).max(100).parse(input.limit)
  const before = z
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .parse(input.beforeSequence)
  const version = z
    .number()
    .int()
    .nonnegative()
    .max(Number.MAX_SAFE_INTEGER)
    .parse(input.contextVersion)
  const rows = (
    await input.client.query<Record<string, unknown>>(
      `WITH completed AS (
      SELECT t.id FROM project_assistant.turns t
      JOIN project_assistant.generation_attempts a ON a.id=t.current_attempt_id
      JOIN project_assistant.messages u ON u.id=t.message_id
      JOIN project_assistant.messages answer ON answer.id=(a.state->>'messageId')::uuid
      WHERE t.conversation_id=$1 AND a.state->>'kind'='completed' AND a.context_version=$2
        AND u.sequence<$3 AND (t.pi_chat OR answer.sequence<$3)
        AND NOT EXISTS (SELECT 1 FROM project_assistant.withdrawn_messages w WHERE w.message_id IN(u.id,answer.id))
      ORDER BY u.sequence DESC LIMIT $4)
     SELECT ${historyMessageColumns} FROM completed ct JOIN project_assistant.messages m ON m.turn_id=ct.id
     JOIN project_assistant.conversation_participants cp ON cp.id=m.participant_id
     ${historyMessageJoins('$3')}
     ORDER BY m.sequence`,
      [input.conversationId, version, before, limit]
    )
  ).rows
  return MessageRowsSchema.parse(rows)
}
