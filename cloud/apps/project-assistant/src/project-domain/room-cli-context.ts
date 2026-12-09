import {
  RoomCliIntentSchema,
  SnapshotIdSchema,
  SubjectSchema
} from '@orca-cloud/project-assistant-contract'
import type { Pool } from 'pg'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { getContextSnapshot } from '../project-context/context-snapshot-store.js'
import { hostDigest } from './execution-access.js'
import type { ContextCommand } from './execution-context.js'
import { mapRevocationReason, revokeErrorFromLiveState } from './execution-revocation.js'
import { domainResult, fail } from './domain-error.js'

export function createRoomCliContext(pool: Pool, issuer: string) {
  async function read(token: string, command?: ContextCommand | 'start') {
    return domainTransaction(pool, async (client) => {
      const digest = hostDigest(token)
      const lookup = (
        await client.query<{
          id: string
          snapshot_id: string
          subject: string
          phase: string
          revocation_reason: string | null
          revoked: boolean
          matched_revoked: boolean
          attempt_current: boolean
          turn_active: boolean
          lease_live: boolean
          host_live: boolean
          host_revoked: boolean
          host_authorized: boolean
          project_archived: boolean
          member_active: boolean
          room_visible: boolean
        }>(
          `SELECT r.id, r.snapshot_id, h.subject, r.phase, r.revocation_reason,
                  (r.revoked_at IS NOT NULL) AS revoked,
                  (r.digest IS NULL AND r.revoked_digest = $1) AS matched_revoked,
                  (t.current_attempt_id = a.id) AS attempt_current,
                  t.active AS turn_active,
                  (a.lease_expires_at > clock_timestamp()) AS lease_live,
                  (h.expires_at > clock_timestamp()) AS host_live,
                  h.revoked AS host_revoked,
                  (h.subject = t.requested_by AND a.room_cli_authorizer = h.subject) AS host_authorized,
                  (p.status = 'archived') AS project_archived,
                  (pm.status = 'active') AS member_active,
                  (m.id IS NOT NULL) AS room_visible
           FROM project_assistant.room_cli_stages r
           JOIN project_assistant.context_snapshots s ON s.id = r.snapshot_id
           JOIN project_assistant.generation_attempts a ON a.id = s.attempt_id
           JOIN project_assistant.turns t ON t.id = r.turn_id
           JOIN project_assistant.execution_hosts h ON h.id = r.host_id AND h.project_id = t.project_id
           JOIN project_assistant.projects p ON p.id = t.project_id
           LEFT JOIN project_assistant.project_members pm
             ON pm.project_id = t.project_id AND pm.subject = t.requested_by
           LEFT JOIN project_assistant.visible_room_members m
             ON m.project_id = t.project_id AND m.conversation_id = t.conversation_id AND m.subject = t.requested_by
           WHERE r.digest = $1
              OR (r.digest IS NULL AND r.revoked_digest = $1 AND r.phase IN ('revoked', 'retired'))`,
          [digest]
        )
      ).rows[0]
      if (!lookup) fail('not-found')
      if (
        lookup.matched_revoked ||
        lookup.phase === 'revoked' ||
        (lookup.phase === 'retired' && (lookup.revoked || lookup.revocation_reason !== null))
      )
        fail(mapRevocationReason(lookup.revocation_reason ?? 'run-cancelled'))
      const liveError = revokeErrorFromLiveState({
        memberActive: lookup.member_active,
        hostRevoked: lookup.host_revoked,
        projectArchived: lookup.project_archived,
        roomVisible: lookup.room_visible,
        turnActive: lookup.turn_active
      })
      if (liveError) fail(liveError)
      if (
        !lookup.attempt_current ||
        !lookup.host_authorized ||
        !lookup.host_live ||
        !lookup.lease_live
      )
        fail('not-found')

      const snapshot = await getContextSnapshot({
        client,
        identity: {
          kind: 'project-assistant-user',
          issuer,
          subject: SubjectSchema.parse(lookup.subject)
        },
        input: { snapshotId: SnapshotIdSchema.parse(lookup.snapshot_id) }
      })
      const row = (
        await client.query(
          `SELECT r.id, r.turn_id, r.stage_index, t.room_cli
           FROM project_assistant.room_cli_stages r
           JOIN project_assistant.turns t ON t.id = r.turn_id
           WHERE r.id = $1 AND r.digest = $2 AND r.phase = $3
           FOR UPDATE OF r`,
          [lookup.id, digest, command === 'start' ? 'claimed' : 'running']
        )
      ).rows[0]
      if (!row) fail('not-found')
      if (!command) return true
      const sources = [
        ...snapshot.context.entries.map((e) => ({ ref: e.id, text: e.text })),
        ...snapshot.history.map((m) => ({ ref: m.id, text: m.text })),
        ...(snapshot.plan ? [{ ref: snapshot.plan.planId, text: snapshot.plan.markdown }] : [])
      ]
      if (command === 'start' || command.name === 'get_task_context') {
        const intent = RoomCliIntentSchema.parse(row.room_cli)
        const stage = intent.stages[row.stage_index]
        if (!stage) fail('invalid-input')
        const previous = await client.query<{
          stage_index: number
          answer: string
          snapshot_id: string
        }>(
          `SELECT stage_index,answer,snapshot_id FROM project_assistant.room_cli_stages
           WHERE turn_id=$1 AND stage_index<$2 AND phase='complete' ORDER BY stage_index`,
          [row.turn_id, row.stage_index]
        )
        if (previous.rows.length !== row.stage_index) fail('version-conflict')
        for (const id of new Set(previous.rows.map((receipt) => receipt.snapshot_id))) {
          if (id !== snapshot.id)
            await getContextSnapshot({
              client,
              identity: {
                kind: 'project-assistant-user',
                issuer,
                subject: SubjectSchema.parse(lookup.subject)
              },
              input: { snapshotId: SnapshotIdSchema.parse(id) }
            })
        }
        if (command === 'start')
          await client.query(
            "UPDATE project_assistant.room_cli_stages SET phase='running',started=true WHERE id=$1",
            [row.id]
          )
        return {
          stage,
          index: row.stage_index,
          previousStages: previous.rows.map(
            (r) => '### ' + intent.stages[r.stage_index]!.agent + '\n\n' + r.answer
          ),
          request: snapshot.currentMessage.text,
          sources: sources.slice(-60).map((s) => ({ ref: s.ref, excerpt: s.text.slice(0, 240) }))
        }
      }
      if (command.name === 'search_project_context')
        return sources
          .filter((s) => s.text.toLowerCase().includes(command.arguments.query.toLowerCase()))
          .slice(0, 30)
          .map((s) => ({ ref: s.ref, excerpt: s.text.slice(0, 500) }))
      const source = sources.find((s) => s.ref === command.arguments.ref)
      if (!source) fail('not-found')
      const offset = command.arguments.offset
      return {
        text: source.text.slice(offset, offset + 12000),
        nextOffset: source.text.length > offset + 12000 ? offset + 12000 : null
      }
    })
  }
  return {
    start: (token: string) => domainResult(() => read(token, 'start')),
    authorize: (token: string) => domainResult(() => read(token)),
    call: (token: string, command: ContextCommand) => domainResult(() => read(token, command))
  }
}
