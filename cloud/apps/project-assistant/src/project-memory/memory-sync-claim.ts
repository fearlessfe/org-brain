import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  RequestIdSchema,
  VersionSchema,
  type Identity,
  type ProjectId
} from '@orca-cloud/project-assistant-contract'
import type { Pool, PoolClient } from 'pg'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { fail } from '../project-domain/domain-error.js'
import { requireProject } from '../project-domain/project-access.js'

const ClaimSchema = z.object({
  owner: RequestIdSchema,
  generation: z.coerce.number().pipe(VersionSchema)
})
export type MemorySyncClaim = z.infer<typeof ClaimSchema> & {
  identity: Identity
  projectId: ProjectId
}

export function acquireMemorySyncClaim(input: {
  pool: Pool
  identity: Identity
  projectId: ProjectId
  leaseMs: number
}) {
  return domainTransaction(input.pool, async (client) => {
    await requireProject({ ...input, client, write: true })
    const result = await client.query<Record<string, unknown>>(
      `INSERT INTO project_assistant.memory_sync_claims(project_id,owner,generation,lease_until)
       VALUES ($1,$2,1,clock_timestamp()+$3*interval '1 millisecond')
       ON CONFLICT (project_id) DO UPDATE SET owner=EXCLUDED.owner,
         generation=memory_sync_claims.generation+1,lease_until=EXCLUDED.lease_until
       WHERE memory_sync_claims.lease_until<=clock_timestamp()
       RETURNING owner,generation`,
      [input.projectId, randomUUID(), input.leaseMs]
    )
    return result.rows.length === 0
      ? null
      : {
          ...ClaimSchema.parse(result.rows[0]),
          identity: input.identity,
          projectId: input.projectId
        }
  })
}

export function memoryClaimTransaction<T>(
  input: {
    pool: Pool
    claim: MemorySyncClaim
    leaseMs: number
  },
  operation: (client: PoolClient) => Promise<T>
) {
  return domainTransaction(input.pool, async (client) => {
    await requireProject({ ...input.claim, client, write: true })
    const args = [input.claim.projectId, input.claim.owner, input.claim.generation, input.leaseMs]
    const updated = await client.query(
      `UPDATE project_assistant.memory_sync_claims
       SET lease_until=clock_timestamp()+$4*interval '1 millisecond'
       WHERE project_id=$1 AND owner=$2 AND generation=$3 AND lease_until>clock_timestamp()
       RETURNING project_id`,
      args
    )
    if (updated.rowCount !== 1) fail('service-unavailable')
    const result = await operation(client)
    const check = await client.query(
      `SELECT project_id FROM project_assistant.memory_sync_claims
       WHERE project_id=$1 AND owner=$2 AND generation=$3 AND lease_until>clock_timestamp()`,
      args.slice(0, 3)
    )
    if (check.rowCount !== 1) fail('service-unavailable')
    return result
  })
}

export async function releaseMemorySyncClaim(pool: Pool, claim: MemorySyncClaim) {
  await pool.query(
    `UPDATE project_assistant.memory_sync_claims SET lease_until=clock_timestamp()
     WHERE project_id=$1 AND owner=$2 AND generation=$3`,
    [claim.projectId, claim.owner, claim.generation]
  )
}
