import type { ApiError } from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'

export type RevocationErrorCode =
  | 'forbidden'
  | 'host-revoked'
  | 'room-access-revoked'
  | 'project-archived'
  | 'run-revoked'

export type DispatchRevocationCode = RevocationErrorCode | 'cancelled'

export const REVOCATION_ERROR_CODES: ReadonlySet<ApiError['code']> = new Set<ApiError['code']>([
  'host-revoked',
  'room-access-revoked',
  'run-revoked',
  'forbidden',
  'project-archived',
  'cancelled'
])

export function mapRevocationReason(reason: string | null | undefined): RevocationErrorCode {
  switch (reason) {
    case 'host-revoked':
      return 'host-revoked'
    case 'room-access-revoked':
      return 'room-access-revoked'
    case 'member-revoked':
      return 'forbidden'
    case 'project-archived':
      return 'project-archived'
    case 'run-cancelled':
      return 'run-revoked'
    default:
      return 'run-revoked'
  }
}

export function mapDispatchRevocationCode(input: {
  status?: string | null
  revocationReason?: string | null
}): DispatchRevocationCode {
  if (
    input.status === 'cancelling' ||
    input.status === 'cancelled' ||
    input.revocationReason === 'run-cancelled'
  ) {
    return 'cancelled'
  }
  return mapRevocationReason(input.revocationReason)
}

export function revokeErrorFromLiveState(state: {
  memberActive: boolean
  hostRevoked: boolean
  projectArchived: boolean
  roomVisible?: boolean
  turnActive?: boolean
}): ApiError['code'] | null {
  if (!state.memberActive) return 'forbidden'
  if (state.hostRevoked) return 'host-revoked'
  if (state.projectArchived) return 'project-archived'
  if (state.roomVisible === false) return 'room-access-revoked'
  if (state.turnActive === false) return 'run-revoked'
  return null
}

/** Host stop-ack for a revoked run: records the local stop and makes the run terminal. */
export async function acknowledgeRevokedRunStop(
  client: PoolClient,
  hostId: string,
  runId: string,
  evidence: string
) {
  const run = await client.query(
    `UPDATE project_assistant.execution_runs
     SET revocation_stopped_at = COALESCE(revocation_stopped_at, clock_timestamp()),
         phase = CASE WHEN phase IN ('queued', 'claimed', 'running') THEN 'failed' ELSE phase END,
         verdict = CASE WHEN phase IN ('queued', 'claimed', 'running') THEN 'exited' ELSE verdict END,
         evidence = CASE WHEN revocation_stopped_at IS NULL THEN $3 ELSE evidence END,
         context_digest = NULL
     WHERE id = $1 AND host_id = $2 AND revoked_at IS NOT NULL
     RETURNING id`,
    [runId, hostId, evidence]
  )
  return run.rowCount ? ('execution-run' as const) : null
}

/**
 * Offline timeout terminal convergence: expires revoked runs after 30s without setting
 * `revocation_stopped_at`, so `stopConfirmed` remains `false` until an explicit stop-ack arrives.
 */
export async function convergeTimedOutRevokedRuns(
  client: PoolClient,
  scope: { hostId?: string; planId?: string }
) {
  const hostId = scope.hostId ?? null
  const planId = scope.planId ?? null
  const timedOutRuns = await client.query<{ id: string }>(
    `UPDATE project_assistant.execution_runs
     SET phase = 'failed',
         verdict = 'exited',
         evidence = COALESCE(evidence, 'Revoked by service; local host stop confirmation timed out.'),
         context_digest = NULL
     WHERE ($1::uuid IS NULL OR host_id = $1)
       AND ($2::uuid IS NULL OR plan_id = $2)
       AND revoked_at IS NOT NULL
       AND revocation_stopped_at IS NULL
       AND revoked_at <= clock_timestamp() - interval '30 seconds'
       AND phase IN ('queued', 'claimed', 'running')
     RETURNING id`,
    [hostId, planId]
  )
  return {
    convergedExecutionRunCount: timedOutRuns.rowCount ?? 0,
    convergedStageCount: 0
  }
}

/**
 * Delivers unacknowledged revocations on `poll` without treating absence from `activeRunIds`
 * as local stop proof; expired timed-out runs stop re-delivering unless still in `activeRunIds`.
 */
export async function collectHostRevokedRuns(
  client: PoolClient,
  hostId: string,
  activeRunIds?: readonly string[]
) {
  const active = activeRunIds ? [...activeRunIds] : null
  const converged = await convergeTimedOutRevokedRuns(client, { hostId })
  const runRows = await client.query<{ id: string; revocation_reason: string | null }>(
    `UPDATE project_assistant.execution_runs
     SET revocation_delivered_at = COALESCE(revocation_delivered_at, clock_timestamp())
     WHERE host_id = $1
       AND revoked_at IS NOT NULL
       AND revocation_reason IS NOT NULL
       AND revocation_stopped_at IS NULL
       AND (
         revoked_at > clock_timestamp() - interval '30 seconds'
         OR ($2::uuid[] IS NOT NULL AND id = ANY($2::uuid[]))
       )
     RETURNING id, revocation_reason`,
    [hostId, active]
  )
  return {
    convergedRunCount: converged.convergedExecutionRunCount,
    revokedRuns: runRows.rows.map((row) => ({
      runId: row.id,
      code: mapRevocationReason(row.revocation_reason)
    }))
  }
}
