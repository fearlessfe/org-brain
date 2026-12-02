import {
  ProjectIdSchema,
  TurnIdSchema,
  type Identity,
  type TurnId
} from '@orca-cloud/project-assistant-contract'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import type { GenerationClaim } from '../ports/generation.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { fail } from '../project-domain/domain-error.js'
import {
  authorizeTurn,
  isActive,
  readGeneration,
  setGenerationState
} from './generation-records.js'
import type { GenerationHooks } from './generation-hooks.js'

export const LeaseSchema = z.number().int().min(100).max(300_000)
export async function claimTurn(input: {
  client: PoolClient
  identity: Identity
  turnId: TurnId
  workerId: string
  leaseMs: number
  hooks: GenerationHooks
}): Promise<GenerationClaim> {
  const leaseMs = LeaseSchema.parse(input.leaseMs),
    workerId = z.string().min(1).max(200).parse(input.workerId)
  const { record } = await authorizeTurn({ ...input, write: true })
  if (record.turn.attempt.state.kind !== 'queued') fail('attempt-conflict')
  if (record.piChat && !input.hooks.piChatEnabled) fail('unsupported-capability')
  const head = await input.client.query(
    'SELECT 1 FROM project_assistant.room_generation_heads WHERE conversation_id=$1 AND turn_id=$2',
    [record.turn.conversationId, record.turn.id]
  )
  if (!head.rowCount) fail('active-turn')
  await input.client.query(
    `UPDATE project_assistant.generation_attempts SET worker_id=$2,generation=generation+1,
    lease_expires_at=clock_timestamp()+$3::int*interval '1 millisecond' WHERE id=$1`,
    [record.turn.attempt.id, workerId, leaseMs]
  )
  await setGenerationState(input.client, record, { kind: 'extracting' })
  await input.hooks.recordChange?.({
    client: input.client,
    projectId: record.projectId,
    kind: 'turn'
  })
  const current = await readGeneration(input.client, input.turnId)
  if (!current.leaseExpiresAt || !current.leaseLive) fail('attempt-conflict')
  return {
    identity: input.identity,
    projectId: record.projectId,
    turnId: input.turnId,
    attemptId: record.turn.attempt.id,
    workerId,
    generation: current.generation,
    leaseExpiresAt: current.leaseExpiresAt.toISOString()
  }
}
export async function requireClaim(client: PoolClient, claim: GenerationClaim) {
  const { record, project } = await authorizeTurn({
    client,
    identity: claim.identity,
    turnId: claim.turnId,
    write: true
  })
  if (record.projectId !== claim.projectId || record.turn.requestedBy !== claim.identity.subject)
    fail('not-found')
  if (record.turn.attempt.id !== claim.attemptId || record.generation !== claim.generation)
    fail('attempt-conflict')
  if (record.turn.attempt.state.kind === 'cancelled') fail('cancelled')
  if (
    record.workerId !== claim.workerId ||
    !isActive(record.turn.attempt.state) ||
    !record.leaseLive
  )
    fail('attempt-conflict')
  return { record, project }
}
export async function renewClaim(
  client: PoolClient,
  claim: GenerationClaim,
  leaseMs: number,
  hooks: GenerationHooks = {}
) {
  const { record: claimedRecord } = await requireClaim(client, claim)
  if (claimedRecord.turn.attempt.state.kind === 'streaming')
    await hooks.assertSnapshotSources?.({
      client,
      claim,
      snapshotId: claimedRecord.turn.attempt.state.snapshotId
    })
  await client.query(
    "UPDATE project_assistant.generation_attempts SET lease_expires_at=clock_timestamp()+$2::int*interval '1 millisecond' WHERE id=$1",
    [claim.attemptId, LeaseSchema.parse(leaseMs)]
  )
  const record = await readGeneration(client, claim.turnId)
  if (!record.leaseExpiresAt) fail('attempt-conflict')
  return { ...claim, leaseExpiresAt: record.leaseExpiresAt.toISOString() }
}
const mayRunInRoom = `EXISTS (
  SELECT 1 FROM project_assistant.visible_room_members m
  JOIN project_assistant.projects p ON p.id=m.project_id
  WHERE m.conversation_id=t.conversation_id AND m.subject=t.requested_by AND p.status='active'
)`

export async function recoverExpired(pool: Pool, hooks: GenerationHooks, limit: number) {
  const rows = z.array(z.object({ turnId: TurnIdSchema, projectId: ProjectIdSchema })).parse(
    (
      await pool.query<Record<string, unknown>>(
        `SELECT t.id AS "turnId",t.project_id AS "projectId" FROM project_assistant.turns t
      JOIN project_assistant.generation_attempts a ON a.id=t.current_attempt_id
      WHERE t.active AND ((a.lease_expires_at<=clock_timestamp() AND (NOT t.pi_chat OR $2)) OR
        (t.pi_chat AND a.state->>'kind'='queued' AND NOT ${mayRunInRoom}))
      ORDER BY a.lease_expires_at NULLS LAST,t.id LIMIT $1`,
        [z.number().int().min(1).max(100).parse(limit), Boolean(hooks.piChatEnabled)]
      )
    ).rows
  )
  let recovered = 0
  for (const row of rows)
    recovered += await domainTransaction(pool, async (client) => {
      await client.query('SELECT id FROM project_assistant.projects WHERE id=$1 FOR UPDATE', [
        row.projectId
      ])
      const record = await readGeneration(client, row.turnId)
      if (!isActive(record.turn.attempt.state) || record.leaseLive) return 0
      const visible =
        record.piChat &&
        (
          await client.query(
            `SELECT 1 FROM project_assistant.turns t WHERE t.id=$1 AND ${mayRunInRoom}`,
            [row.turnId]
          )
        ).rows.length > 0
      if (record.piChat && !visible) {
        await setGenerationState(client, record, {
          kind: 'cancelled',
          checkpoint: record.checkpoint
        })
      } else if (!record.leaseExpiresAt) {
        return 0
      } else if (record.piChat && hooks.piChatEnabled) {
        await client.query(
          `UPDATE project_assistant.generation_attempts SET worker_id=NULL,lease_expires_at=NULL
           WHERE id=$1`,
          [record.turn.attempt.id]
        )
        await setGenerationState(client, record, { kind: 'queued' })
      } else {
        await setGenerationState(client, record, {
          kind: 'interrupted',
          checkpoint: record.checkpoint,
          reason: 'lease-expired'
        })
      }
      await hooks.recordChange?.({ client, projectId: row.projectId, kind: 'turn' })
      return 1
    })
  return { recovered }
}

export async function requireUnexpiredLease(client: PoolClient, claim: GenerationClaim) {
  const live = await client.query(
    `SELECT 1 FROM project_assistant.generation_attempts
     WHERE id=$1 AND worker_id=$2 AND generation=$3 AND lease_expires_at>clock_timestamp()`,
    [claim.attemptId, claim.workerId, claim.generation]
  )
  if (live.rows.length !== 1) fail('attempt-conflict')
}
