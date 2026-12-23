import type { Pool, PoolClient } from 'pg'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { hostDigest } from './execution-access.js'
import type { ContextCommand } from './execution-context.js'
import { mapDispatchRevocationCode, revokeErrorFromLiveState } from './execution-revocation.js'
import { domainResult, fail } from './domain-error.js'

export function createLocalDispatchMcpContext(pool: Pool) {
  async function read(token: string, command?: ContextCommand | 'start') {
    return domainTransaction(pool, async (client) => {
      const digest = hostDigest(token)
      return readLocalDispatchMcpContext(client, digest, command)
    })
  }
  return {
    start: (token: string) => domainResult(() => read(token, 'start')),
    authorize: (token: string) => domainResult(() => read(token)),
    call: (token: string, command: ContextCommand) => domainResult(() => read(token, command))
  }
}

async function readLocalDispatchMcpContext(
  client: PoolClient,
  digest: string,
  command?: ContextCommand | 'start'
) {
  const row = (
    await client.query<{
      attempt_id: string
      dispatch_id: string
      project_id: string
      conversation_id: string
      requested_by: string
      uses_shared_room_context: boolean
      task_title: string
      task_prompt: string
      action: string
      execution_policy: string
      dispatch_status: string
      attempt_status: string
      revocation_reason: string | null
      revoked: boolean
      matched_revoked: boolean
      lease_live: boolean
      host_live: boolean
      host_revoked: boolean
      host_authorized: boolean
      project_archived: boolean
      member_active: boolean
      room_visible: boolean
    }>(
      `SELECT
         a.id AS attempt_id,
         d.id AS dispatch_id,
         d.project_id,
         d.conversation_id,
         d.requested_by,
         d.uses_shared_room_context,
         d.task_title,
         d.task_prompt,
         d.action,
         d.execution_policy,
         d.status AS dispatch_status,
         a.status AS attempt_status,
         d.revocation_reason,
         (d.revoked_at IS NOT NULL OR a.revoked_at IS NOT NULL) AS revoked,
         (a.context_digest IS NULL AND a.revoked_context_digest = $1) AS matched_revoked,
         (a.lease_expires_at > clock_timestamp()) AS lease_live,
         (h.expires_at > clock_timestamp()) AS host_live,
         h.revoked AS host_revoked,
         (h.subject = d.requested_by) AS host_authorized,
         (p.status = 'archived') AS project_archived,
         (pm.status = 'active') AS member_active,
         (m.id IS NOT NULL) AS room_visible
       FROM project_assistant.local_dispatch_attempts a
       JOIN project_assistant.local_agent_dispatches d ON d.id = a.dispatch_id
       JOIN project_assistant.execution_hosts h ON h.id = a.host_id AND h.project_id = d.project_id
       JOIN project_assistant.projects p ON p.id = d.project_id
       LEFT JOIN project_assistant.project_members pm
         ON pm.project_id = d.project_id AND pm.subject = d.requested_by
       LEFT JOIN project_assistant.visible_room_members m
         ON m.project_id = d.project_id
        AND m.conversation_id = d.conversation_id
        AND m.subject = d.requested_by
       WHERE a.context_digest = $1
          OR (a.context_digest IS NULL AND a.revoked_context_digest = $1)`,
      [digest]
    )
  ).rows[0]
  if (!row) fail('not-found')
  if (
    row.matched_revoked ||
    row.revoked ||
    row.dispatch_status === 'revoking' ||
    row.dispatch_status === 'revoked' ||
    row.dispatch_status === 'cancelling' ||
    row.dispatch_status === 'cancelled'
  ) {
    fail(
      mapDispatchRevocationCode({
        status: row.dispatch_status,
        revocationReason: row.revocation_reason
      })
    )
  }
  const liveError = revokeErrorFromLiveState({
    memberActive: row.member_active,
    hostRevoked: row.host_revoked,
    projectArchived: row.project_archived,
    roomVisible: row.room_visible,
    turnActive: true
  })
  if (liveError) fail(liveError)
  if (!row.host_authorized || !row.host_live || !row.lease_live) fail('not-found')
  if (!command) return true

  const sources = [{ ref: row.dispatch_id, text: `# ${row.task_title}\n\n${row.task_prompt}` }]
  if (row.uses_shared_room_context) {
    const entries = await client.query<{ ref: string; text: string }>(
      `SELECT entry->>'id' AS ref, entry->>'text' AS text
       FROM project_assistant.projects p
       JOIN project_assistant.context_versions v
         ON v.project_id = p.id AND v.version = p.context_version
       CROSS JOIN LATERAL jsonb_array_elements(v.payload->'entries') WITH ORDINALITY AS e(entry, position)
       WHERE p.id = $1 AND (
         entry->'source'->>'kind' = 'manual' OR EXISTS (
           SELECT 1 FROM project_assistant.messages m
           WHERE m.id::text = entry->'source'->>'messageId' AND m.conversation_id = $2
             AND NOT EXISTS (SELECT 1 FROM project_assistant.withdrawn_messages x WHERE x.message_id = m.id)
         )
       )
       ORDER BY e.position`,
      [row.project_id, row.conversation_id]
    )
    sources.push(...entries.rows)
  }
  if (command === 'start' || command.name === 'get_task_context') {
    return {
      dispatchId: row.dispatch_id,
      action: row.action,
      executionPolicy: row.execution_policy,
      taskTitle: row.task_title,
      request: row.task_prompt,
      sources: sources.slice(-60).map((s) => ({ ref: s.ref, excerpt: s.text.slice(0, 240) }))
    }
  }
  if (command.name === 'search_project_context') {
    return sources
      .filter((s) => s.text.toLowerCase().includes(command.arguments.query.toLowerCase()))
      .slice(0, 30)
      .map((s) => ({ ref: s.ref, excerpt: s.text.slice(0, 500) }))
  }
  const source = sources.find((s) => s.ref === command.arguments.ref)
  if (!source) fail('not-found')
  const offset = command.arguments.offset
  return {
    text: source.text.slice(offset, offset + 12000),
    nextOffset: source.text.length > offset + 12000 ? offset + 12000 : null
  }
}
