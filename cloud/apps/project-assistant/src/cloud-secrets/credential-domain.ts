import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import {
  CloudSecretReceiptSchema,
  CloudSecretRequestSchema,
  CloudSecretUploadDetailsSchema,
  CloudSecretUseDetailsSchema,
  CloudSecretRegistrationSchema,
  CloudCredentialLookupSchema,
  CloudCredentialLookupResultSchema,
  SecretOperationSchemas,
  type Identity,
  type OperationInput
} from '@orca-cloud/project-assistant-contract'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import type { GenerationClaim } from '../ports/generation.js'
import { requireClaim } from '../generation/generation-claims.js'
import { authorizeTurn, isActive } from '../generation/generation-records.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { domainResult, fail, parseCommand } from '../project-domain/domain-error.js'
import { createCredentialCipher } from './encrypted-credentials.js'
import type { CloudSecretExecutor } from './secret-executor.js'
import { credentialIdentity, credentialService } from './credential-identity.js'

type Receipt = z.infer<typeof CloudSecretReceiptSchema>
type Request = z.infer<typeof CloudSecretRequestSchema>
const RowSchema = z.object({
  id: z.string().uuid(),
  generation: z.coerce.number().int(),
  worker_id: z.string(),
  request: CloudSecretRequestSchema,
  state: z.enum(['pending', 'approved', 'executing', 'resolved']),
  receipt: CloudSecretReceiptSchema.nullable(),
  expired: z.boolean()
})
type Address = {
  turnId: GenerationClaim['turnId']
  expectedAttemptId: GenerationClaim['attemptId']
}

export function createCloudSecrets(options: {
  pool: Pool
  key: string
  serverName: string
  issuer: string
  executor?: CloudSecretExecutor
}) {
  const cipher = createCredentialCipher(options.key)
  const serverName = z.string().trim().min(1).max(200).parse(options.serverName)
  const issuer = z.string().url().parse(options.issuer)
  function transaction<T>(work: (client: PoolClient) => Promise<T>) {
    return domainTransaction(options.pool, work)
  }
  async function authorize(client: PoolClient, identity: Identity, address: Address) {
    if (identity.issuer !== issuer) fail('not-found')
    const { record } = await authorizeTurn({
      client,
      identity,
      turnId: address.turnId,
      write: true
    })
    if (record.turn.requestedBy !== identity.subject) fail('not-found')
    if (record.turn.attempt.id !== address.expectedAttemptId) fail('attempt-conflict')
    if (!isActive(record.turn.attempt.state) || !record.leaseLive) fail('attempt-conflict')
    return record
  }
  async function row(client: PoolClient, identity: Identity, address: Address, id?: string) {
    const record = await authorize(client, identity, address)
    const found = await client.query<Record<string, unknown>>(
      `SELECT id,generation,worker_id,request,state,receipt,expires_at<=clock_timestamp() AS expired
       FROM project_assistant.cloud_secret_requests WHERE issuer=$1 AND subject=$2 AND turn_id=$3
       AND attempt_id=$4 ${id ? 'AND id=$5' : "AND state='pending'"} ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
      [issuer, identity.subject, address.turnId, address.expectedAttemptId, ...(id ? [id] : [])]
    )
    if (!found.rows[0]) return null
    const value = RowSchema.parse(found.rows[0])
    if (record.generation !== value.generation || record.workerId !== value.worker_id)
      fail('attempt-conflict')
    return value
  }
  async function resolve(client: PoolClient, id: string, receipt: Receipt) {
    await client.query(
      "UPDATE project_assistant.cloud_secret_requests SET state='resolved',receipt=$2 WHERE id=$1",
      [id, JSON.stringify(receipt)]
    )
    return receipt
  }
  const receipt = (status: Receipt['status'], credentialName: string): Receipt => ({
    status,
    credentialName
  })
  async function create(
    claim: GenerationClaim,
    details:
      | z.infer<typeof CloudSecretUploadDetailsSchema>
      | z.infer<typeof CloudSecretUseDetailsSchema>,
    kind: 'upload' | 'use'
  ) {
    return transaction(async (client) => {
      await requireClaim(client, claim)
      if (claim.identity.issuer !== issuer) fail('not-found')
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        JSON.stringify([issuer, claim.identity.subject])
      ])
      await client.query(
        `UPDATE project_assistant.cloud_secret_requests r SET state='resolved',receipt=jsonb_build_object('status','unavailable','credentialName',r.request->>'credentialName')
         WHERE r.issuer=$1 AND r.subject=$2 AND r.state<>'resolved' AND
         (r.expires_at<=clock_timestamp() OR NOT EXISTS(SELECT 1 FROM project_assistant.turns t JOIN project_assistant.generation_attempts a ON a.id=t.current_attempt_id
         WHERE t.id=r.turn_id AND t.active AND a.id=r.attempt_id AND a.generation=r.generation AND a.worker_id=r.worker_id AND a.lease_expires_at>clock_timestamp()))`,
        [issuer, claim.identity.subject]
      )
      const pending = await client.query(
        "SELECT 1 FROM project_assistant.cloud_secret_requests WHERE issuer=$1 AND subject=$2 AND state<>'resolved'",
        [issuer, claim.identity.subject]
      )
      if (pending.rows.length) return null
      const common = {
        id: randomUUID(),
        turnId: claim.turnId,
        attemptId: claim.attemptId,
        credentialName: details.credentialName,
        ...(details.identity ? { identity: details.identity } : {}),
        reason: details.identity
          ? `${details.identity.service}${details.identity.account ? ` · ${details.identity.account}` : ''}: ${details.reason}`.slice(
              0,
              500
            )
          : details.reason,
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
        serverName
      }
      const use = kind === 'use' ? CloudSecretUseDetailsSchema.parse(details) : null
      const request = CloudSecretRequestSchema.parse(
        use
          ? {
              ...common,
              kind: 'use',
              command: {
                program: use.program,
                argv: use.argv,
                delivery: use.delivery,
                cwd: '/work'
              }
            }
          : { ...common, kind: 'upload' }
      )
      await client.query(
        `INSERT INTO project_assistant.cloud_secret_requests(id,issuer,subject,turn_id,attempt_id,generation,worker_id,request,state,expires_at)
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
    request: Request,
    signal: AbortSignal
  ): Promise<Receipt> {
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
            return {
              kind: 'done',
              receipt: receipt('unavailable', request.credentialName)
            } as const
          if (value.state === 'resolved')
            return {
              kind: 'done',
              receipt: value.receipt ?? receipt('unavailable', request.credentialName)
            } as const
          if (value.expired)
            return {
              kind: 'done',
              receipt: await resolve(client, request.id, receipt('expired', request.credentialName))
            } as const
          if (value.state === 'approved' && request.kind === 'use') {
            await client.query(
              "UPDATE project_assistant.cloud_secret_requests SET state='executing' WHERE id=$1",
              [request.id]
            )
            const secret = await client.query<{ envelope: unknown }>(
              'SELECT envelope FROM project_assistant.cloud_credentials WHERE issuer=$1 AND subject=$2 AND name=$3',
              [issuer, claim.identity.subject, request.credentialName]
            )
            if (!secret.rows[0])
              return {
                kind: 'done',
                receipt: await resolve(
                  client,
                  request.id,
                  receipt('missing', request.credentialName)
                )
              } as const
            return { kind: 'execute', envelope: secret.rows[0].envelope } as const
          }
          return { kind: 'waiting' } as const
        })
        if (next.kind === 'done') return next.receipt
        if (next.kind === 'execute' && request.kind === 'use') {
          let status: Receipt['status'] = 'unavailable'
          const bytes = cipher.open(
            issuer,
            claim.identity.subject,
            request.credentialName,
            next.envelope
          )
          try {
            await transaction((client) => requireClaim(client, claim))
            if (!signal.aborted && options.executor) {
              const result = await options.executor.execute({
                operationId: request.id,
                subject: claim.identity.subject,
                credentialName: request.credentialName,
                command: request.command,
                value: bytes,
                signal
              })
              status = result === 'unverifiable' ? 'unavailable' : result
            }
          } finally {
            bytes.fill(0)
          }
          return await transaction(async (client) => {
            await requireClaim(client, claim)
            return resolve(client, request.id, receipt(status, request.credentialName))
          })
        }
        await delay(100, undefined, { signal })
      }
    } catch {}
    return receipt('unavailable', request.credentialName)
  }
  return {
    getSecretCapability: ({
      identity
    }: {
      identity: Identity
      input: OperationInput<'getSecretCapability'>
    }) =>
      domainResult(async () => {
        if (identity.issuer !== issuer) fail('not-found')
        return {
          protocol: 'orca-cloud-secrets-v1' as const,
          input: true,
          use: Boolean(options.executor),
          serverName
        }
      }),
    getSecretRequest: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'getSecretRequest'>
    }) =>
      domainResult(() =>
        transaction(async (client) => {
          const command = parseCommand(SecretOperationSchemas.getSecretRequest.input, input)
          const value = await row(client, identity, command)
          if (!value || value.expired) return { request: null }
          // Older clients parse strict v1 objects; identity is displayed through the reason.
          const { identity: _identity, ...request } = value.request
          return { request }
        })
      ),
    submitSecret: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'submitSecret'>
    }) =>
      domainResult(() =>
        transaction(async (client) => {
          const command = parseCommand(SecretOperationSchemas.submitSecret.input, input)
          const value = await row(client, identity, command, command.id)
          if (!value) fail('not-found')
          if (value.state === 'resolved')
            return value.receipt ?? receipt('unavailable', value.request.credentialName)
          if (value.expired)
            return resolve(client, value.id, receipt('expired', value.request.credentialName))
          if (value.state !== 'pending' || value.request.kind !== 'upload') fail('attempt-conflict')
          const name = value.request.credentialName
          const stored = await client.query(
            'INSERT INTO project_assistant.cloud_credentials(issuer,subject,name,envelope,identity) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING name',
            [
              issuer,
              identity.subject,
              name,
              JSON.stringify(cipher.seal(issuer, identity.subject, name, command.value)),
              value.request.identity ? JSON.stringify(value.request.identity) : null
            ]
          )
          return resolve(
            client,
            value.id,
            receipt(stored.rows.length ? 'submitted' : 'unavailable', name)
          )
        })
      ),
    resolveSecretRequest: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'resolveSecretRequest'>
    }) =>
      domainResult(() =>
        transaction(async (client) => {
          const command = parseCommand(SecretOperationSchemas.resolveSecretRequest.input, input)
          const value = await row(client, identity, command, command.id)
          if (!value) fail('not-found')
          const name = value.request.credentialName
          if (value.state === 'resolved') return value.receipt ?? receipt('unavailable', name)
          if (value.expired) return resolve(client, value.id, receipt('expired', name))
          if (value.state === 'approved' || value.state === 'executing')
            return receipt('approved', name)
          if (command.decision === 'cancel')
            return resolve(client, value.id, receipt('cancelled', name))
          if (value.request.kind !== 'use' || !options.executor) fail('unsupported-capability')
          await client.query(
            "UPDATE project_assistant.cloud_secret_requests SET state='approved' WHERE id=$1",
            [value.id]
          )
          return receipt('approved', name)
        })
      ),
    forClaim(claim: GenerationClaim) {
      return {
        find: async (input: unknown) => {
          const query = CloudCredentialLookupSchema.parse(input)
          return transaction(async (client) => {
            await requireClaim(client, claim)
            if (claim.identity.issuer !== issuer) fail('not-found')
            const result = await client.query<{ name: string; identity: unknown }>(
              `SELECT name,identity FROM project_assistant.cloud_credentials WHERE issuer=$1 AND subject=$2
               AND identity->>'service'=$3 AND ($4::text IS NULL OR identity->>'account'=$4)
               ORDER BY created_at,name LIMIT 51`,
              [
                issuer,
                claim.identity.subject,
                credentialService(query.service),
                query.account ?? null
              ]
            )
            return CloudCredentialLookupResultSchema.parse({
              credentials: result.rows.slice(0, 50).map((row) => ({
                ...credentialIdentity(row.identity),
                credentialName: row.name
              })),
              more: result.rows.length > 50
            })
          })
        },
        request: async (input: unknown, signal: AbortSignal) => {
          const registration = CloudSecretRegistrationSchema.safeParse(input)
          const details = registration.success
            ? {
                credentialName: `credential-${randomUUID()}`,
                reason: registration.data.reason,
                identity: credentialIdentity({
                  service: registration.data.service,
                  account: registration.data.account,
                  kind: registration.data.kind
                })
              }
            : CloudSecretUploadDetailsSchema.parse(input)
          const request = await create(claim, details, 'upload')
          return request ? wait(claim, request, signal) : receipt('busy', details.credentialName)
        },
        use: async (input: unknown, signal: AbortSignal) => {
          const details = CloudSecretUseDetailsSchema.parse(input)
          if (!options.executor) return receipt('unavailable', details.credentialName)
          const storedIdentity = await transaction(async (client) => {
            await requireClaim(client, claim)
            if (claim.identity.issuer !== issuer) fail('not-found')
            const stored = await client.query<{ identity: unknown }>(
              'SELECT identity FROM project_assistant.cloud_credentials WHERE issuer=$1 AND subject=$2 AND name=$3',
              [issuer, claim.identity.subject, details.credentialName]
            )
            return stored.rows[0]
          })
          if (!storedIdentity) return receipt('missing', details.credentialName)
          const { identity: _identity, ...command } = details
          const request = await create(
            claim,
            {
              ...command,
              ...(storedIdentity.identity
                ? { identity: credentialIdentity(storedIdentity.identity) }
                : {})
            },
            'use'
          )
          return request ? wait(claim, request, signal) : receipt('busy', details.credentialName)
        }
      }
    }
  }
}
export type CloudSecrets = ReturnType<typeof createCloudSecrets>
export type CloudSecretToolSession = ReturnType<CloudSecrets['forClaim']>
