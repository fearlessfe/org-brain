import { createHmac } from 'node:crypto'
import {
  RoomCliIntentSchema,
  SnapshotIdSchema,
  SubjectSchema,
  type RoomCliIntent,
  type Snapshot
} from '@orca-cloud/project-assistant-contract'
import type { Pool, PoolClient } from 'pg'
import type { ModelStreamEvent } from '../ports/model.js'
import type { GenerationClaim } from '../ports/generation.js'
import { requireClaim } from '../generation/generation-claims.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { getContextSnapshot } from '../project-context/context-snapshot-store.js'
import { hostDigest } from './execution-access.js'
import type { ContextCommand } from './execution-context.js'
import { DomainError, domainResult, fail } from './domain-error.js'

const liveStage = `FROM project_assistant.room_cli_stages r
 JOIN project_assistant.context_snapshots s ON s.id=r.snapshot_id
 JOIN project_assistant.generation_attempts a ON a.id=s.attempt_id
 JOIN project_assistant.turns t ON t.current_attempt_id=a.id AND t.id=r.turn_id AND t.active
 JOIN project_assistant.execution_hosts h ON h.id=r.host_id AND h.project_id=t.project_id
 JOIN project_assistant.projects p ON p.id=h.project_id AND p.owner_subject=t.requested_by
 JOIN project_assistant.visible_room_members m ON m.conversation_id=t.conversation_id AND m.subject=t.requested_by
 WHERE h.subject=t.requested_by AND a.room_cli_authorizer=h.subject AND p.status='active'
 AND NOT h.revoked AND h.expires_at>clock_timestamp() AND a.lease_expires_at>clock_timestamp()`

export async function pollRoomCli(
  client: PoolClient,
  host: string,
  token: string,
  runningOnly: boolean
) {
  const row = (
    await client.query<{ id: string; phase: string }>(
      `SELECT r.id,r.phase ${liveStage} AND r.host_id=$1 AND
     (r.phase IN ('claimed','running') OR (r.phase='queued' AND NOT $2))
     ORDER BY (r.phase='queued'),a.created_at,r.stage_index LIMIT 1 FOR UPDATE OF r`,
      [host, runningOnly]
    )
  ).rows[0]
  if (!row) return null
  const contextToken = createHmac('sha256', token)
    .update('orca-room-stage-v2:' + row.id)
    .digest('hex')
  if (row.phase === 'queued')
    await client.query(
      "UPDATE project_assistant.room_cli_stages SET phase='claimed',digest=$2 WHERE id=$1",
      [row.id, hostDigest(contextToken)]
    )
  return { runId: row.id, room: true, roomProtocol: 2, contextToken }
}

type StageReceipt = {
  kind: 'observe' | 'room-result' | 'fail' | 'complete'
  runId: string
  answer?: string
  evidence?: string
}
export async function settleRoomCli(client: PoolClient, host: string, action: StageReceipt) {
  const row = (
    await client.query<{ phase: string; answer: string | null }>(
      'SELECT phase,answer FROM project_assistant.room_cli_stages WHERE host_id=$1 AND id=$2 FOR UPDATE',
      [host, action.runId]
    )
  ).rows[0]
  if (!row) return false
  if (action.kind === 'complete') fail('invalid-input')
  const answer = action.answer ?? action.evidence
  const terminal = action.kind === 'room-result' ? 'complete' : 'failed'
  if (row.phase === 'complete' || row.phase === 'failed') {
    if (action.kind !== 'observe' && row.phase === terminal && row.answer === answer) return true
    fail('version-conflict')
  }
  const live = await client.query(
    `SELECT 1 ${liveStage} AND r.id=$1 AND r.phase IN ('claimed','running')`,
    [action.runId]
  )
  if (!live.rowCount) fail('version-conflict')
  if (action.kind === 'observe') return true
  if (terminal === 'complete' && row.phase !== 'running') fail('version-conflict')
  await client.query(
    'UPDATE project_assistant.room_cli_stages SET phase=$2,answer=$3,digest=NULL WHERE id=$1',
    [action.runId, terminal, answer]
  )
  await client.query("SELECT pg_notify('orca_room_stage', $1)", [action.runId])
  return true
}

function stageFailure(message: string, retryable: boolean): ModelStreamEvent {
  return {
    kind: 'error',
    error: { code: 'model-failed', message: message.slice(0, 512), retryable }
  }
}

type StageRow = {
  id: string
  phase: string
  answer: string | null
  label: string
  online: boolean
  started: boolean
}
const stageColumns = `r.id,r.phase,r.answer,r.started,h.label,
  (NOT h.revoked AND h.expires_at>clock_timestamp() AND h.room_stage_seen>clock_timestamp()-interval '45 seconds'
   AND h.room_stage_agents IS NOT NULL) IS TRUE AS online`

async function prepareStage(
  client: PoolClient,
  claim: GenerationClaim,
  intent: RoomCliIntent,
  snapshot: Snapshot,
  index: number
) {
  const { project, record } = await requireClaim(client, claim)
  if (project.owner !== claim.identity.subject || record.snapshotId !== snapshot.id)
    fail('not-found')
  const prior = (
    await client.query<StageRow & { snapshot_id: string }>(
      `SELECT ${stageColumns},r.snapshot_id
    FROM project_assistant.room_cli_stages r JOIN project_assistant.execution_hosts h ON h.id=r.host_id
    JOIN project_assistant.context_snapshots s ON s.id=r.snapshot_id
    JOIN project_assistant.generation_attempts a ON a.id=s.attempt_id
    WHERE r.turn_id=$1 AND r.stage_index=$2 ORDER BY a.number DESC LIMIT 1`,
      [claim.turnId, index]
    )
  ).rows[0]
  if (prior?.snapshot_id === snapshot.id) return prior
  if (prior?.phase === 'complete') {
    await getContextSnapshot({
      client,
      identity: claim.identity,
      input: { snapshotId: SnapshotIdSchema.parse(prior.snapshot_id) }
    })
    return prior
  }
  if (prior?.started)
    throw new DomainError({
      code: 'attempt-conflict',
      retryable: false,
      message:
        'This stage already started on the host. Check its local changes and submit a new request for any remaining work.'
    })
  const hosts = await client.query<{ id: string; label: string }>(
    `SELECT h.id,h.label FROM project_assistant.execution_hosts h
    WHERE h.project_id=$1 AND h.subject=$2 AND NOT h.revoked AND h.expires_at>clock_timestamp()
    AND h.room_stage_seen>clock_timestamp()-interval '30 seconds' AND h.room_stage_agents @> $3::text[]
    AND ($6::uuid IS NULL OR h.id=$6) AND ($4::text IS NULL OR h.label=$4) AND (NOT EXISTS(SELECT 1 FROM project_assistant.room_cli_stages WHERE turn_id=$5)
      OR h.id IN (SELECT host_id FROM project_assistant.room_cli_stages WHERE turn_id=$5))`,
    [
      claim.projectId,
      claim.identity.subject,
      intent.stages.slice(index).map((s) => s.agent),
      intent.host ?? null,
      claim.turnId,
      intent.hostId ?? null
    ]
  )
  const host = hosts.rows[0]
  if (!host || hosts.rows.length !== 1)
    throw new DomainError({
      code: 'unsupported-capability',
      retryable: true,
      message: host
        ? 'Multiple hosts match. Specify @host and the paired host name.'
        : 'The paired host is unavailable or lacks the requested CLI stage protocol or agents.'
    })
  const result = await client.query<{ id: string }>(
    `INSERT INTO project_assistant.room_cli_stages(turn_id,snapshot_id,host_id,stage_index)
    VALUES($1,$2,$3,$4) RETURNING id`,
    [claim.turnId, snapshot.id, host.id, index]
  )
  const inserted = result.rows[0]
  if (!inserted) fail('service-unavailable')
  return {
    id: inserted.id,
    phase: 'queued',
    answer: null,
    started: false,
    online: true,
    label: host.label
  }
}

export async function* streamRoomCli(
  pool: Pool,
  claim: GenerationClaim,
  intent: RoomCliIntent,
  snapshot: Snapshot,
  signal: AbortSignal,
  waitForReceipt: (id: string, signal: AbortSignal) => Promise<void>
): AsyncGenerator<ModelStreamEvent> {
  for (const [index, stage] of intent.stages.entries()) {
    let row: StageRow
    try {
      row = await domainTransaction(pool, (client) =>
        prepareStage(client, claim, intent, snapshot, index)
      )
    } catch (error) {
      if (!(error instanceof DomainError)) throw error
      yield { kind: 'error', error: error.detail }
      return
    }
    if (index === 0)
      yield {
        kind: 'delta',
        text: row.label + ' · ' + intent.stages.map((s) => s.agent).join(' → ') + '\n\n'
      }
    while (row.phase !== 'complete') {
      if (signal.aborted) return
      if (row.phase === 'failed' || row.phase === 'retired' || !row.online) {
        yield stageFailure(
          row.answer ?? 'The execution host disconnected or the stage was retired.',
          !row.started
        )
        return
      }
      await waitForReceipt(row.id, signal)
      if (signal.aborted) return
      const latest = await pool.query<StageRow>(
        `SELECT ${stageColumns} FROM project_assistant.room_cli_stages r
        JOIN project_assistant.execution_hosts h ON h.id=r.host_id WHERE r.id=$1`,
        [row.id]
      )
      if (!latest.rows[0]) fail('not-found')
      row = latest.rows[0]
    }
    yield {
      kind: 'delta',
      text: (index ? '\n\n' : '') + '### ' + stage.agent + '\n\n' + row.answer
    }
  }
  yield { kind: 'finished', reason: 'complete', usage: { inputTokens: 0, outputTokens: 0 } }
}

export function createRoomCliContext(pool: Pool, issuer: string) {
  async function read(token: string, command?: ContextCommand | 'start') {
    return domainTransaction(pool, async (client) => {
      const digest = hostDigest(token)
      const scope = (
        await client.query(`SELECT r.snapshot_id,h.subject ${liveStage} AND r.digest=$1`, [digest])
      ).rows[0]
      if (!scope) fail('not-found')
      const snapshot = await getContextSnapshot({
        client,
        identity: {
          kind: 'project-assistant-user',
          issuer,
          subject: SubjectSchema.parse(scope.subject)
        },
        input: { snapshotId: SnapshotIdSchema.parse(scope.snapshot_id) }
      })
      // Snapshot access holds the project lock shared with cancellation, host revocation and stage receipts.
      const row = (
        await client.query(
          `SELECT r.id,r.turn_id,r.stage_index,t.room_cli ${liveStage} AND r.digest=$1 AND r.phase=$2 FOR UPDATE OF r`,
          [digest, command === 'start' ? 'claimed' : 'running']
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
                subject: SubjectSchema.parse(scope.subject)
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
