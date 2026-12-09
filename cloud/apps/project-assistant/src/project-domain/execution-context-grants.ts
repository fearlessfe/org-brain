import type { PoolClient } from 'pg'
import { fail } from './domain-error.js'
import { mapRevocationReason, revokeErrorFromLiveState } from './execution-revocation.js'

export async function resolveExecutionContextGrant(client: PoolClient, digest: string) {
  const manual = (
    await client.query<{
      plan_id: string
      subject: string
      revision: number
      expired: boolean
      project_archived: boolean
      member_active: boolean
      room_visible: boolean
    }>(
      `SELECT g.plan_id, g.subject, g.revision,
              (g.expires_at <= clock_timestamp()) AS expired,
              (p.status = 'archived') AS project_archived,
              (pm.status = 'active') AS member_active,
              EXISTS (
                SELECT 1 FROM project_assistant.plans pl2
                LEFT JOIN project_assistant.plan_work w ON w.plan_id = pl2.id
                JOIN project_assistant.plan_versions v
                  ON v.plan_id = pl2.id AND v.version = COALESCE(w.version, pl2.current_version)
                JOIN project_assistant.generation_attempts ga ON ga.id = v.attempt_id
                JOIN project_assistant.turns t ON t.id = ga.turn_id
                JOIN project_assistant.visible_room_members m
                  ON m.conversation_id = t.conversation_id AND m.subject = g.subject
                WHERE pl2.id = g.plan_id
              ) AS room_visible
       FROM project_assistant.execution_context_grants g
       JOIN project_assistant.plans pl ON pl.id = g.plan_id
       JOIN project_assistant.projects p ON p.id = pl.project_id
       LEFT JOIN project_assistant.project_members pm
         ON pm.project_id = pl.project_id AND pm.subject = g.subject
       WHERE g.digest = $1`,
      [digest]
    )
  ).rows[0]
  if (manual) {
    if (manual.expired) fail('not-found')
    const liveError = revokeErrorFromLiveState({
      memberActive: manual.member_active,
      hostRevoked: false,
      projectArchived: manual.project_archived,
      roomVisible: manual.room_visible
    })
    if (liveError) fail(liveError)
    return manual
  }
  const runGrant = (
    await client.query<{
      plan_id: string
      subject: string
      revision: number
      phase: string
      revocation_reason: string | null
      matched_revoked: boolean
      host_live: boolean
      host_revoked: boolean
      project_archived: boolean
      member_active: boolean
      room_visible: boolean
    }>(
      `SELECT r.plan_id, r.actor AS subject, r.attempt AS revision, r.phase, r.revocation_reason,
              (r.context_digest IS NULL AND r.revoked_context_digest = $1) AS matched_revoked,
              (h.expires_at > clock_timestamp()) AS host_live,
              h.revoked AS host_revoked,
              (p.status = 'archived') AS project_archived,
              (pm.status = 'active') AS member_active,
              EXISTS (
                SELECT 1 FROM project_assistant.plans pl2
                LEFT JOIN project_assistant.plan_work w ON w.plan_id = pl2.id
                JOIN project_assistant.plan_versions v
                  ON v.plan_id = pl2.id AND v.version = COALESCE(w.version, pl2.current_version)
                JOIN project_assistant.generation_attempts ga ON ga.id = v.attempt_id
                JOIN project_assistant.turns t ON t.id = ga.turn_id
                JOIN project_assistant.visible_room_members m
                  ON m.conversation_id = t.conversation_id AND m.subject = r.actor
                WHERE pl2.id = r.plan_id
              ) AS room_visible
       FROM project_assistant.execution_runs r
       JOIN project_assistant.execution_hosts h ON h.id = r.host_id
       JOIN project_assistant.projects p ON p.id = r.project_id
       LEFT JOIN project_assistant.project_members pm
         ON pm.project_id = r.project_id AND pm.subject = r.actor
       WHERE r.context_digest = $1 OR (r.context_digest IS NULL AND r.revoked_context_digest = $1)`,
      [digest]
    )
  ).rows[0]
  if (!runGrant) fail('not-found')
  if (runGrant.matched_revoked || runGrant.revocation_reason)
    fail(mapRevocationReason(runGrant.revocation_reason))
  const liveError = revokeErrorFromLiveState({
    memberActive: runGrant.member_active,
    hostRevoked: runGrant.host_revoked,
    projectArchived: runGrant.project_archived,
    roomVisible: runGrant.room_visible
  })
  if (liveError) fail(liveError)
  if (!runGrant.host_live || (runGrant.phase !== 'claimed' && runGrant.phase !== 'running'))
    fail('not-found')
  return runGrant
}
