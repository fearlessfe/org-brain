import {
  OperationSchemas,
  ProjectIdSchema,
  SnapshotSchema,
  SnapshotIdSchema,
  type Identity,
  type OperationInput,
  type Snapshot
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { fail, parseCommand } from '../project-domain/domain-error.js'
import { MessageRowsSchema, messageColumns } from '../project-domain/domain-rows.js'
import { requireConversation, requireProject } from '../project-domain/project-access.js'
import { getContextVersion } from './context-versions.js'
import { versionSources } from './context-visibility.js'
import { assertContextSources } from './context-patch.js'
import { fingerprintModelInput } from './snapshot-input.js'
import { verifyCheckpointSnapshot } from '../conversation-history/checkpoint-snapshot.js'

export { assertSnapshotSources } from '../conversation-history/snapshot-source-access.js'

const SnapshotRowSchema = z.object({ payload: SnapshotSchema })

export async function getTurnSnapshot(input: {
  client: PoolClient
  identity: Identity
  input: OperationInput<'getTurnSnapshot'>
}) {
  const command = parseCommand(OperationSchemas.getTurnSnapshot.input, input.input)
  const result = await input.client.query<Record<string, unknown>>(
    `SELECT a.snapshot_id FROM project_assistant.turns t
    JOIN project_assistant.generation_attempts a ON a.id=t.current_attempt_id WHERE t.id=$1`,
    [command.turnId]
  )
  const row = z.object({ snapshot_id: SnapshotIdSchema }).safeParse(result.rows[0])
  if (!row.success) fail('not-found')
  return getContextSnapshot({ ...input, input: { snapshotId: row.data.snapshot_id } })
}

// P05 owns the attempt lock and claim validation; this function never opens another transaction.
export async function persistContextSnapshot(input: {
  client: PoolClient
  identity: Identity
  snapshot: Snapshot
  secretInteractions?: boolean
}) {
  const snapshot = parseCommand(SnapshotSchema, input.snapshot)
  if (
    snapshot.subject !== input.identity.subject ||
    snapshot.context.projectId !== snapshot.projectId
  )
    fail('not-found')
  const project = await requireProject({ ...input, projectId: snapshot.projectId, write: true })
  if (project.contextVersion !== snapshot.context.version)
    fail('version-conflict', project.contextVersion)
  const context = await getContextVersion({
    ...input,
    projectId: snapshot.projectId,
    conversationId: snapshot.currentMessage.conversationId
  })
  if (JSON.stringify(context) !== JSON.stringify(snapshot.context)) fail('invalid-input')
  if (snapshot.memory.records.length > 0) fail('invalid-input')
  const access = await requireConversation({
    ...input,
    conversationId: snapshot.currentMessage.conversationId,
    write: true
  })
  if (access.project.id !== snapshot.projectId) fail('not-found')
  const attempt = await input.client.query(
    `SELECT a.id FROM project_assistant.generation_attempts a
     JOIN project_assistant.turns t ON t.id = a.turn_id
     WHERE a.id = $1 AND t.project_id = $2 AND t.conversation_id = $3 AND t.message_id = $4 AND t.id = $5`,
    [
      snapshot.attemptId,
      snapshot.projectId,
      snapshot.currentMessage.conversationId,
      snapshot.currentMessage.id,
      snapshot.currentMessage.turnId
    ]
  )
  if (attempt.rows.length !== 1) fail('not-found')
  const messages = MessageRowsSchema.parse(
    (
      await input.client.query<Record<string, unknown>>(
        `SELECT ${messageColumns} FROM project_assistant.messages m
     JOIN project_assistant.conversation_participants cp ON cp.id = m.participant_id WHERE m.id = $1`,
        [snapshot.currentMessage.id]
      )
    ).rows
  )
  if (JSON.stringify(messages[0]) !== JSON.stringify(snapshot.currentMessage)) fail('invalid-input')
  if (
    snapshot.inputFingerprint !== fingerprintModelInput(snapshot.input) ||
    snapshot.budget.countedInputTokens > snapshot.budget.inputTokens
  )
    fail('invalid-input')
  const checkpointId = await verifyCheckpointSnapshot({
    ...input,
    snapshot,
    projectName: project.name
  })
  const existing = await input.client.query<Record<string, unknown>>(
    'SELECT payload FROM project_assistant.context_snapshots WHERE attempt_id = $1',
    [snapshot.attemptId]
  )
  if (existing.rows.length > 0) {
    if (
      JSON.stringify(SnapshotRowSchema.parse(existing.rows[0]).payload) !== JSON.stringify(snapshot)
    )
      fail('attempt-conflict')
    return snapshot
  }
  await input.client.query(
    `INSERT INTO project_assistant.context_snapshots(id,project_id,subject,attempt_id,context_version,payload)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [
      snapshot.id,
      snapshot.projectId,
      snapshot.subject,
      snapshot.attemptId,
      snapshot.context.version,
      JSON.stringify(snapshot)
    ]
  )
  if (checkpointId)
    await input.client.query(
      'INSERT INTO project_assistant.snapshot_checkpoints(snapshot_id,checkpoint_id,template_version) VALUES($1,$2,$3)',
      [snapshot.id, checkpointId, snapshot.input.templateVersion]
    )
  return snapshot
}

export async function getContextSnapshot(input: {
  client: PoolClient
  identity: Identity
  input: OperationInput<'getSnapshot'>
}) {
  const command = parseCommand(OperationSchemas.getSnapshot.input, input.input)
  const scope = await input.client.query<Record<string, unknown>>(
    'SELECT project_id AS "projectId" FROM project_assistant.context_snapshots WHERE id = $1',
    [command.snapshotId]
  )
  if (scope.rows.length !== 1) fail('not-found')
  const { projectId } = z.object({ projectId: ProjectIdSchema }).parse(scope.rows[0])
  await requireProject({ ...input, projectId })
  const rows = await input.client.query<Record<string, unknown>>(
    'SELECT payload FROM project_assistant.context_snapshots WHERE id = $1 AND project_id = $2',
    [command.snapshotId, projectId]
  )
  const snapshot = SnapshotRowSchema.parse(rows.rows[0]).payload
  await requireConversation({ ...input, conversationId: snapshot.currentMessage.conversationId })
  await assertContextSources({
    ...input,
    projectId,
    conversationId: snapshot.currentMessage.conversationId,
    sources: [
      ...versionSources(snapshot.context),
      ...snapshot.memory.records.flatMap((record) =>
        record.sources.flatMap((source) => ('kind' in source ? [] : [source.source]))
      )
    ]
  })
  for (const conversationId of new Set(
    snapshot.memory.records.flatMap((record) =>
      record.sources.flatMap((source) => ('kind' in source ? [source.conversationId] : []))
    )
  ))
    await requireConversation({ ...input, conversationId })
  const withdrawn = await input.client.query(
    `SELECT 1 FROM project_assistant.withdrawn_messages WHERE message_id=ANY($1::uuid[]) LIMIT 1`,
    [
      [
        snapshot.currentMessage.id,
        ...snapshot.history.map((m) => m.id),
        ...snapshot.memory.records.flatMap((r) =>
          r.sources.flatMap((s) =>
            'kind' in s ? [s.messageId] : s.source.kind === 'message' ? [s.source.messageId] : []
          )
        )
      ]
    ]
  )
  const stale = await input.client.query(
    `SELECT 1 FROM project_assistant.snapshot_checkpoints sc
     JOIN project_assistant.conversation_checkpoints c ON c.id=sc.checkpoint_id
     JOIN project_assistant.conversation_checkpoint_state s ON s.conversation_id=c.conversation_id
     WHERE sc.snapshot_id=$1 AND c.epoch<>s.epoch`,
    [snapshot.id]
  )
  if (withdrawn.rows.length || stale.rows.length) fail('not-found')
  return snapshot
}
