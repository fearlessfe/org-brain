import {
  OperationSchemas,
  ProjectIdSchema,
  SnapshotSchema,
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
import { fingerprintModelInput } from './snapshot-input.js'
import { verifyDiscussionRecords } from '../project-memory/discussion-sources.js'

const SnapshotRowSchema = z.object({ payload: SnapshotSchema })

// P05 owns the attempt lock and claim validation; this function never opens another transaction.
export async function persistContextSnapshot(input: {
  client: PoolClient
  identity: Identity
  snapshot: Snapshot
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
  const context = await getContextVersion({ ...input, projectId: snapshot.projectId })
  if (JSON.stringify(context) !== JSON.stringify(snapshot.context)) fail('invalid-input')
  if (
    snapshot.memory.kind === 'available' &&
    !(await verifyDiscussionRecords({
      ...input,
      projectId: snapshot.projectId,
      version: context.version,
      records: snapshot.memory.records
    }))
  )
    fail('invalid-input')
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
  return snapshot
}
