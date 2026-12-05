import {
  ConversationIdSchema,
  ProjectIdSchema,
  RoomCliIntentSchema,
  SnapshotIdSchema,
  TurnSchema,
  TurnEventSchema,
  type Identity,
  type TurnId,
  type TurnEvent,
  type GenerationState
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { fail } from '../project-domain/domain-error.js'
import { requireConversation } from '../project-domain/project-access.js'

const RecordSchema = z.object({
  turn: TurnSchema,
  projectId: ProjectIdSchema,
  piChat: z.boolean(),
  roomCli: RoomCliIntentSchema.nullable(),
  snapshotId: SnapshotIdSchema.nullable(),
  workerId: z.string().nullable(),
  generation: z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  leaseExpiresAt: z.coerce.date().nullable(),
  leaseLive: z.boolean(),
  checkpoint: z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  text: z.string(),
  contextVersion: z.coerce.number().int().nonnegative().nullable()
})
export type GenerationRecord = z.infer<typeof RecordSchema>
export function isActive(state: GenerationState) {
  return state.kind === 'queued' || state.kind === 'extracting' || state.kind === 'streaming'
}
export async function readGeneration(client: PoolClient, turnId: TurnId) {
  const result = await client.query<Record<string, unknown>>(
    `SELECT jsonb_build_object('id', t.id, 'conversationId', t.conversation_id,
      'messageId', t.message_id, 'requestedBy', t.requested_by, 'requestId', t.request_id,
      'inputFingerprint', t.input_fingerprint, 'mode', t.mode,
      'attempt', jsonb_build_object('id', a.id, 'turnId', t.id, 'number', a.number,
        'state', a.state, 'usage', a.usage)) AS turn,
      t.project_id AS "projectId", t.pi_chat AS "piChat", t.room_cli AS "roomCli", a.snapshot_id AS "snapshotId", a.worker_id AS "workerId", a.generation,
      a.lease_expires_at AS "leaseExpiresAt",
      COALESCE(a.lease_expires_at > clock_timestamp(), false) AS "leaseLive",
      a.checkpoint_sequence AS checkpoint, a.checkpoint_text AS text,
      a.context_version AS "contextVersion"
     FROM project_assistant.turns t JOIN project_assistant.generation_attempts a ON a.id=t.current_attempt_id
     WHERE t.id=$1 FOR UPDATE OF t, a`,
    [turnId]
  )
  if (!result.rows[0]) fail('not-found')
  return RecordSchema.parse(result.rows[0])
}
export async function authorizeTurn(input: {
  client: PoolClient
  identity: Identity
  turnId: TurnId
  write?: boolean
}) {
  const row = (
    await input.client.query<Record<string, unknown>>(
      'SELECT conversation_id AS "conversationId" FROM project_assistant.turns WHERE id=$1',
      [input.turnId]
    )
  ).rows[0]
  if (!row) fail('not-found')
  const { conversationId } = z.object({ conversationId: ConversationIdSchema }).parse(row)
  const access = await requireConversation({ ...input, conversationId })
  return { record: await readGeneration(input.client, input.turnId), project: access.project }
}
export async function appendTurnEvent(input: {
  client: PoolClient
  record: GenerationRecord
  event: TurnEvent['event']
}) {
  const sequence = z
    .object({ sequence: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER) })
    .parse(
      (
        await input.client.query<Record<string, unknown>>(
          'UPDATE project_assistant.turns SET next_event_sequence=next_event_sequence+1 WHERE id=$1 RETURNING next_event_sequence-1 AS sequence',
          [input.record.turn.id]
        )
      ).rows[0]
    ).sequence
  const event = TurnEventSchema.parse({
    contractVersion: 1,
    turnId: input.record.turn.id,
    attemptId: input.record.turn.attempt.id,
    sequence,
    event:
      input.event.kind === 'checkpoint' && input.event.state.kind === 'streaming'
        ? { ...input.event, state: { ...input.event.state, checkpoint: sequence } }
        : input.event
  })
  await input.client.query(
    'INSERT INTO project_assistant.turn_events(turn_id,attempt_id,sequence,event) VALUES ($1,$2,$3,$4)',
    [event.turnId, event.attemptId, sequence, JSON.stringify(event.event)]
  )
  return event
}
export async function setGenerationState(
  client: PoolClient,
  record: GenerationRecord,
  state: GenerationState
) {
  const active = isActive(state)
  await client.query('UPDATE project_assistant.generation_attempts SET state=$2 WHERE id=$1', [
    record.turn.attempt.id,
    JSON.stringify(state)
  ])
  await client.query('UPDATE project_assistant.turns SET active=$2 WHERE id=$1', [
    record.turn.id,
    active
  ])
  return appendTurnEvent({ client, record, event: { kind: 'state', state } })
}
