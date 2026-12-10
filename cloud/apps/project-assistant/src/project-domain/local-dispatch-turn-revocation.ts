import type { PoolClient } from 'pg'
import { recordLocalDispatchAuditEvent } from './local-dispatches.js'

const ACTIVE_DISPATCH_STATUSES = `'awaiting-confirmation','queued','claimed','starting','running','awaiting-approval','awaiting-input','recovery-pending'`

// Mirrors cancelLocalDispatch's status/notify semantics so a cancelled or
// superseded turn cannot leave confirmable or executing dispatches behind.
export async function revokeTurnLocalDispatches(
  client: PoolClient,
  input: {
    projectId: string
    turnId: string
    actorSubject: string | null
    excludeAttemptId?: string
  }
): Promise<void> {
  const revoked = await client.query<{ id: string; host_id: string }>(
    `UPDATE project_assistant.local_agent_dispatches d
     SET status = CASE
           WHEN d.status IN ('awaiting-confirmation', 'queued') THEN 'cancelled'
           ELSE 'cancelling'
         END,
         revoked_at = COALESCE(d.revoked_at, clock_timestamp()),
         revocation_reason = COALESCE(d.revocation_reason, 'run-cancelled'),
         revocation_stopped_at = CASE
           WHEN d.status IN ('awaiting-confirmation', 'queued')
             THEN COALESCE(d.revocation_stopped_at, clock_timestamp())
           ELSE d.revocation_stopped_at
         END,
         updated_at = clock_timestamp()
     WHERE d.project_id = $1
       AND d.turn_id = $2
       AND ($3::uuid IS NULL OR d.generation_attempt_id IS DISTINCT FROM $3::uuid)
       AND d.status IN (${ACTIVE_DISPATCH_STATUSES})
     RETURNING d.id, d.host_id`,
    [input.projectId, input.turnId, input.excludeAttemptId ?? null]
  )
  if (!revoked.rows.length) return
  await client.query(
    `UPDATE project_assistant.local_dispatch_attempts a
     SET revoked_context_digest = COALESCE(a.context_digest, a.revoked_context_digest),
         context_digest = NULL,
         lease_expires_at = NULL,
         revoked_at = COALESCE(a.revoked_at, clock_timestamp()),
         revocation_stopped_at = CASE
           WHEN a.status = 'queued' THEN COALESCE(a.revocation_stopped_at, clock_timestamp())
           ELSE a.revocation_stopped_at
         END,
         status = CASE WHEN a.status = 'queued' THEN 'cancelled' ELSE 'cancelling' END,
         updated_at = clock_timestamp()
     WHERE a.dispatch_id = ANY($1::uuid[])
       AND a.status IN ('queued','claimed','starting','running','awaiting-approval','awaiting-input','recovery-pending')`,
    [revoked.rows.map((row) => row.id)]
  )
  for (const row of revoked.rows) {
    await recordLocalDispatchAuditEvent(client, {
      projectId: input.projectId,
      dispatchId: row.id,
      actorSubject: input.actorSubject,
      action: 'cancelled',
      details: { reason: 'turn-cancelled' }
    })
    await client.query(`SELECT pg_notify('orca_local_dispatch', $1)`, [
      JSON.stringify({
        kind: 'cancelled',
        dispatchId: row.id,
        hostId: row.host_id,
        projectId: input.projectId
      })
    ])
  }
}
