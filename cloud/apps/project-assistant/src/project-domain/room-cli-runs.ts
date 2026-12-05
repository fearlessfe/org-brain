import { createHmac } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import {
  parseRoomCliRequest,
  RoomCliStagesSchema,
  SnapshotIdSchema,
  SubjectSchema,
  type Snapshot
} from '@orca-cloud/project-assistant-contract'
import type { Pool, PoolClient } from 'pg'
import type { ModelStreamEvent } from '../ports/model.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { getContextSnapshot } from '../project-context/context-snapshot-store.js'
import { hostDigest } from './execution-access.js'
import type { ContextCommand } from './execution-context.js'
import { domainResult, fail } from './domain-error.js'

const liveRun = `FROM project_assistant.room_cli_runs r
 JOIN project_assistant.context_snapshots s ON s.id=r.snapshot_id
 JOIN project_assistant.generation_attempts a ON a.id=s.attempt_id
 JOIN project_assistant.turns t ON t.current_attempt_id=a.id AND t.active
 JOIN project_assistant.execution_hosts h ON h.id=r.host_id AND h.project_id=s.project_id
 JOIN project_assistant.projects p ON p.id=h.project_id AND p.owner_subject=t.requested_by
 JOIN project_assistant.visible_room_members m ON m.conversation_id=t.conversation_id AND m.subject=t.requested_by
 WHERE h.subject=t.requested_by AND p.status='active' AND NOT h.revoked AND h.expires_at>clock_timestamp()
 AND a.lease_expires_at>clock_timestamp()`

export async function pollRoomCli(
  client: PoolClient,
  host: string,
  token: string,
  runningOnly: boolean
) {
  const row = (
    await client.query<{ id: string; phase: string }>(
      `SELECT r.id,r.phase ${liveRun} AND r.host_id=$1 AND (r.phase='running' OR (r.phase='queued' AND NOT $2))
     ORDER BY (r.phase='running') DESC,r.created_at,r.id LIMIT 1`,
      [host, runningOnly]
    )
  ).rows[0]
  if (!row) return null
  const contextToken = createHmac('sha256', token)
    .update('orca-room-run:' + row.id)
    .digest('hex')
  if (row.phase === 'queued')
    await client.query(
      "UPDATE project_assistant.room_cli_runs SET phase='running',digest=$2 WHERE id=$1",
      [row.id, hostDigest(contextToken)]
    )
  return { runId: row.id, room: true, contextToken }
}

export async function settleRoomCli(
  client: PoolClient,
  host: string,
  action: {
    kind: 'observe' | 'room-progress' | 'room-result' | 'fail' | 'complete'
    runId: string
    evidence?: string
    answer?: string
  }
) {
  const row = (
    await client.query<{ phase: string }>(
      'SELECT phase FROM project_assistant.room_cli_runs WHERE host_id=$1 AND id=$2',
      [host, action.runId]
    )
  ).rows[0]
  if (!row) return false
  if (action.kind === 'complete') fail('invalid-input')
  if (action.kind === 'room-progress') {
    if (row.phase === 'running')
      await client.query(
        'UPDATE project_assistant.room_cli_runs SET progress=$2 WHERE id=$1 AND starts_with($2,progress)',
        [action.runId, action.answer]
      )
    return true
  }
  if (row.phase === 'running' && action.kind !== 'observe') {
    await client.query(
      'UPDATE project_assistant.room_cli_runs SET phase=$2,answer=$3,digest=NULL WHERE id=$1',
      [
        action.runId,
        action.kind === 'fail' ? 'failed' : 'complete',
        action.answer ?? action.evidence
      ]
    )
  }
  return true
}

export async function* streamRoomCli(
  pool: Pool,
  snapshot: Snapshot,
  signal: AbortSignal
): AsyncGenerator<ModelStreamEvent> {
  const request = parseRoomCliRequest(snapshot.currentMessage.text)
  if (!request || !RoomCliStagesSchema.safeParse(request.stages).success) {
    yield {
      kind: 'error',
      error: {
        code: 'invalid-input',
        message:
          'Specify one to eight CLI stages, each with an instruction of up to 12000 characters.',
        retryable: false
      }
    }
    return
  }
  const existing = (
    await pool.query<{ id: string; label: string }>(
      'SELECT r.id,h.label FROM project_assistant.room_cli_runs r JOIN project_assistant.execution_hosts h ON h.id=r.host_id WHERE r.snapshot_id=$1',
      [snapshot.id]
    )
  ).rows[0]
  let run = existing
  if (!run) {
    const hosts = await pool.query<{ id: string; label: string }>(
      `SELECT h.id,h.label FROM project_assistant.execution_hosts h
    JOIN project_assistant.projects p ON p.id=h.project_id WHERE p.id=$1 AND p.status='active'
    AND h.subject=p.owner_subject AND h.subject=$2 AND NOT h.revoked AND h.expires_at>clock_timestamp()
    AND h.last_seen>clock_timestamp()-interval '30 seconds' AND h.room_agents @> $3::text[]
    AND ($4::text IS NULL OR h.label=$4)`,
      [
        snapshot.projectId,
        snapshot.subject,
        request.stages.map((s) => s.agent),
        request.host ?? null
      ]
    )
    const host = hosts.rows[0]
    if (!host || hosts.rows.length !== 1) {
      yield {
        kind: 'error',
        error: {
          code: 'unsupported-capability',
          retryable: false,
          message: hosts.rows.length
            ? 'Multiple hosts match. Start the message with @host followed by the paired host name on its own line.'
            : 'No matching host. As workspace owner, pair this repository with orca project worker and check that the requested CLIs are installed.'
        }
      }
      return
    }
    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO project_assistant.room_cli_runs(snapshot_id,host_id,stages)
    VALUES($1,$2,$3) ON CONFLICT(snapshot_id) DO UPDATE SET snapshot_id=EXCLUDED.snapshot_id RETURNING id`,
      [snapshot.id, host.id, JSON.stringify(request.stages)]
    )
    const insertedId = inserted.rows[0]?.id
    if (!insertedId) fail('service-unavailable')
    run = { id: insertedId, label: host.label }
  }
  const runId = run.id
  yield {
    kind: 'delta',
    text: run.label + ' · ' + request.stages.map((s) => s.agent).join(' → ') + '\n\n'
  }
  let published = ''
  while (!signal.aborted) {
    const row = (
      await pool.query<{ phase: string; answer: string; progress: string; online: boolean }>(
        `SELECT r.phase,r.answer,r.progress, (NOT h.revoked AND h.expires_at>clock_timestamp() AND h.last_seen>clock_timestamp()-interval '45 seconds') AS online
      FROM project_assistant.room_cli_runs r JOIN project_assistant.execution_hosts h ON h.id=r.host_id WHERE r.id=$1`,
        [runId]
      )
    ).rows[0]
    if (!row) fail('not-found')
    const latest = row.phase === 'complete' ? row.answer : row.progress
    if (latest.length > published.length && latest.startsWith(published)) {
      yield { kind: 'delta', text: latest.slice(published.length) }
      published = latest
    }
    if (row.phase === 'complete') {
      yield { kind: 'finished', reason: 'complete', usage: { inputTokens: 0, outputTokens: 0 } }
      return
    }
    if (row.phase === 'failed' || !row.online) {
      yield {
        kind: 'error',
        error: {
          code: 'model-failed',
          retryable: true,
          message: row.answer ?? 'The execution host disconnected.'
        }
      }
      return
    }
    await delay(500, undefined, { signal })
  }
}

export function createRoomCliContext(pool: Pool, issuer: string) {
  async function read(token: string, command?: ContextCommand) {
    return domainTransaction(pool, async (client) => {
      const row = (
        await client.query(
          `SELECT r.snapshot_id,r.stages,h.subject ${liveRun} AND r.digest=$1 AND r.phase='running'`,
          [hostDigest(token)]
        )
      ).rows[0]
      if (!row) fail('not-found')
      const snapshot = await getContextSnapshot({
        client,
        identity: {
          kind: 'project-assistant-user',
          issuer,
          subject: SubjectSchema.parse(row.subject)
        },
        input: { snapshotId: SnapshotIdSchema.parse(row.snapshot_id) }
      })
      if (!command) return true
      const sources = [
        ...snapshot.context.entries.map((e) => ({ ref: e.id, text: e.text })),
        ...snapshot.history.map((m) => ({ ref: m.id, text: m.text })),
        ...(snapshot.plan ? [{ ref: snapshot.plan.planId, text: snapshot.plan.markdown }] : [])
      ]
      if (command.name === 'get_task_context')
        return {
          stages: RoomCliStagesSchema.parse(row.stages),
          request: snapshot.currentMessage.text,
          sources: sources.slice(-60).map((s) => ({ ref: s.ref, excerpt: s.text.slice(0, 240) }))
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
    authorize: (token: string) => domainResult(() => read(token)),
    call: (token: string, command: ContextCommand) => domainResult(() => read(token, command))
  }
}
