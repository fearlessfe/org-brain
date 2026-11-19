import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import {
  UserRequestSchema,
  UserRequestReceiptSchema,
  UserRequestAddressSchema,
  type UserRequest,
  type UserRequestReceipt,
  type Identity,
  type CloudSecretRequest
} from '@orca-cloud/project-assistant-contract'
import type { Pool, PoolClient } from 'pg'
import type { GenerationClaim } from '../ports/generation.js'
import { requireClaim } from '../generation/generation-claims.js'
import { authorizeTurn, isActive } from '../generation/generation-records.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { fail } from '../project-domain/domain-error.js'

const RowSchema = z.object({
  id: z.string().uuid(),
  generation: z.coerce.number().int(),
  worker_id: z.string(),
  request: UserRequestSchema,
  state: z.enum(['pending', 'approved', 'executing', 'resolved']),
  receipt: UserRequestReceiptSchema.nullable(),
  expired: z.boolean()
})
export function userRequestReceipt(
  request: UserRequest,
  status: 'unavailable' | 'expired'
): UserRequestReceipt {
  return request.kind === 'question'
    ? { kind: 'answer', status }
    : { credentialName: request.credentialName, status }
}
export function createUserRequestStore(options: {
  pool: Pool
  issuer: string
  serverName: string
}) {
  const issuer = z.string().url().parse(options.issuer)
  const serverName = z.string().trim().min(1).max(200).parse(options.serverName)
  const transaction = <T>(work: (client: PoolClient) => Promise<T>) =>
    domainTransaction(options.pool, work)
  async function row(
    client: PoolClient,
    identity: Identity,
    address: z.infer<typeof UserRequestAddressSchema>,
    id?: string
  ) {
    if (identity.issuer !== issuer) fail('not-found')
    const { record } = await authorizeTurn({
      client,
      identity,
      turnId: address.turnId,
      write: true
    })
    if (record.turn.requestedBy !== identity.subject) fail('not-found')
    if (record.turn.attempt.id !== address.expectedAttemptId) fail('attempt-conflict')
    // A queued attempt has no worker lease and cannot have a pending form yet.
    if (!id && record.turn.attempt.state.kind === 'queued') return null
    if (!isActive(record.turn.attempt.state) || !record.leaseLive) fail('attempt-conflict')
    const found = await client.query<Record<string, unknown>>(
      `SELECT id,generation,worker_id,request,state,receipt,expires_at<=clock_timestamp() AS expired
       FROM project_assistant.user_requests WHERE issuer=$1 AND subject=$2 AND turn_id=$3 AND attempt_id=$4
       ${id ? 'AND id=$5' : "AND state='pending'"} ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
      [issuer, identity.subject, address.turnId, address.expectedAttemptId, ...(id ? [id] : [])]
    )
    if (!found.rows[0]) return null
    const value = RowSchema.parse(found.rows[0])
    if (record.generation !== value.generation || record.workerId !== value.worker_id)
      fail('attempt-conflict')
    return value
  }
  async function resolve(client: PoolClient, id: string, receipt: UserRequestReceipt) {
    await client.query(
      "UPDATE project_assistant.user_requests SET state='resolved',receipt=$2 WHERE id=$1",
      [id, JSON.stringify(receipt)]
    )
    return receipt
  }
  async function create(
    claim: GenerationClaim,
    build: (fields: {
      id: string
      turnId: GenerationClaim['turnId']
      attemptId: GenerationClaim['attemptId']
      expiresAt: string
      serverName: string
    }) => UserRequest
  ) {
    return transaction(async (client) => {
      await requireClaim(client, claim)
      if (claim.identity.issuer !== issuer) fail('not-found')
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        JSON.stringify([issuer, claim.identity.subject])
      ])
      await client.query(
        `UPDATE project_assistant.user_requests r SET state='resolved',receipt=CASE WHEN r.request->>'kind'='question'
         THEN jsonb_build_object('kind','answer','status','unavailable')
         ELSE jsonb_build_object('status','unavailable','credentialName',r.request->>'credentialName') END
         WHERE r.issuer=$1 AND r.subject=$2 AND r.state<>'resolved' AND
         (r.expires_at<=clock_timestamp() OR NOT EXISTS(SELECT 1 FROM project_assistant.turns t JOIN project_assistant.generation_attempts a ON a.id=t.current_attempt_id
         WHERE t.id=r.turn_id AND t.active AND a.id=r.attempt_id AND a.generation=r.generation AND a.worker_id=r.worker_id AND a.lease_expires_at>clock_timestamp()))`,
        [issuer, claim.identity.subject]
      )
      const pending = await client.query(
        "SELECT 1 FROM project_assistant.user_requests WHERE issuer=$1 AND subject=$2 AND state<>'resolved'",
        [issuer, claim.identity.subject]
      )
      if (pending.rows.length) return null
      const request = UserRequestSchema.parse(
        build({
          id: randomUUID(),
          turnId: claim.turnId,
          attemptId: claim.attemptId,
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
          serverName
        })
      )
      await client.query(
        `INSERT INTO project_assistant.user_requests(id,issuer,subject,turn_id,attempt_id,generation,worker_id,request,state,expires_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,'pending',$9)`,
        [
          request.id,
          issuer,
          claim.identity.subject,
          claim.turnId,
          claim.attemptId,
          claim.generation,
          claim.workerId,
          JSON.stringify(request),
          request.expiresAt
        ]
      )
      return request
    })
  }
  async function wait(
    claim: GenerationClaim,
    request: UserRequest,
    signal: AbortSignal,
    execute?: (
      request: Extract<CloudSecretRequest, { kind: 'use' }>,
      signal: AbortSignal
    ) => Promise<UserRequestReceipt>
  ): Promise<UserRequestReceipt> {
    try {
      while (!signal.aborted) {
        const next = await transaction(async (client) => {
          await requireClaim(client, claim)
          const value = await row(
            client,
            claim.identity,
            { turnId: claim.turnId, expectedAttemptId: claim.attemptId },
            request.id
          )
          if (!value)
            return { kind: 'done', receipt: userRequestReceipt(request, 'unavailable') } as const
          if (value.state === 'resolved')
            return {
              kind: 'done',
              receipt: value.receipt ?? userRequestReceipt(request, 'unavailable')
            } as const
          if (value.expired)
            return {
              kind: 'done',
              receipt: await resolve(client, request.id, userRequestReceipt(request, 'expired'))
            } as const
          if (value.state === 'approved' && request.kind === 'use' && execute) {
            await client.query(
              "UPDATE project_assistant.user_requests SET state='executing' WHERE id=$1",
              [request.id]
            )
            return { kind: 'execute' } as const
          }
          return { kind: 'waiting' } as const
        })
        if (next.kind === 'done') return next.receipt
        if (next.kind === 'execute' && request.kind === 'use' && execute) {
          const receipt = await execute(request, signal)
          return transaction(async (client) => {
            await requireClaim(client, claim)
            return resolve(client, request.id, receipt)
          })
        }
        await delay(100, undefined, { signal })
      }
    } catch {}
    return userRequestReceipt(request, 'unavailable')
  }
  return { transaction, row, resolve, create, wait }
}
export type UserRequestStore = ReturnType<typeof createUserRequestStore>
