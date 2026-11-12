import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
  IdentitySchema,
  SnapshotSchema,
  type Result,
  type Turn,
  type Identity
} from '@orca-cloud/project-assistant-contract'
import { createTestDatabase } from './project-database.js'
import { applyMigrations } from '../src/postgres/apply-migrations.js'
import { migrations } from '../src/postgres/migrations.js'
import { domainTransaction } from '../src/postgres/domain-transaction.js'
import { listMessages } from '../src/project-domain/messages.js'
import { createProjectDomain } from '../src/project-domain/project-domain.js'
import { assertProjectCanArchive } from '../src/generation/turn-commands.js'
import { createGenerationDomain } from '../src/generation/generation-domain.js'
import type { GenerationHooks } from '../src/generation/generation-hooks.js'

export const identity = IdentitySchema.parse({
  kind: 'project-assistant-user',
  issuer: 'http://localhost/auth/v1',
  subject: randomUUID()
})
export const stranger = IdentitySchema.parse({ ...identity, subject: randomUUID() })
export function ok<T>(result: Result<T>): T {
  if (result.kind === 'error') throw new Error(result.error.code)
  return result.value
}
export async function generationFixture() {
  const database = await createTestDatabase()
  await database.migrate()
  const sql = readFileSync(
    new URL('../src/postgres/sql/002-generation.sql', import.meta.url),
    'utf8'
  )
  if (!migrations.some((m) => m.version === 2))
    await applyMigrations(database.pool, [
      ...migrations,
      {
        version: 2,
        name: 'generation',
        checksum: createHash('sha256').update(sql).digest('hex'),
        sql
      }
    ])
  await database.pool
    .query(`CREATE TABLE project_assistant.p05_snapshot_fixture(id uuid PRIMARY KEY,payload jsonb NOT NULL);
    CREATE TABLE project_assistant.p05_notification_fixture(project_id uuid NOT NULL);`)
  await database.grantRuntime()
  const hooks: GenerationHooks = {
    persistSnapshot: async ({ client, snapshot }) => {
      await client.query(
        'INSERT INTO project_assistant.p05_snapshot_fixture(id,payload) VALUES($1,$2)',
        [snapshot.id, JSON.stringify(snapshot)]
      )
    },
    recordChange: async ({ client, projectId }) => {
      await client.query(
        'INSERT INTO project_assistant.p05_notification_fixture(project_id) VALUES($1)',
        [projectId]
      )
    },
    patchContext: async ({ client, claim, expectedVersion, patch }) => {
      const result = await client.query(
        'UPDATE project_assistant.projects SET context_version=context_version+1 WHERE id=$1 AND context_version=$2',
        [claim.projectId, expectedVersion]
      )
      if (result.rowCount !== 1) throw new Error('Context fixture conflict')
      return {
        projectId: claim.projectId,
        version: expectedVersion + 1,
        entries: [],
        actor: claim.identity.subject,
        createdAt: new Date().toISOString(),
        change: { kind: 'patch', operations: patch }
      }
    }
  }
  const domain = createGenerationDomain({ pool: database.applicationPool, hooks })
  const projects = createProjectDomain({ pool: database.applicationPool, assertProjectCanArchive })
  async function conversation(owner: Identity = identity) {
    const project = ok(
      await projects.createProject({
        identity: owner,
        input: { requestId: randomUUID(), name: 'P05 fixture' }
      })
    )
    const conversation = ok(
      await projects.createConversation({
        identity: owner,
        input: { projectId: project.id, requestId: randomUUID(), title: 'P05' }
      })
    )
    return { project, conversation }
  }
  async function queued() {
    const { project, conversation: thread } = await conversation()
    const turn = ok(
      await domain.submitTurn({
        identity,
        input: {
          conversationId: thread.id,
          requestId: randomUUID(),
          text: ' Original user text ',
          mode: { kind: 'chat' }
        }
      })
    )
    return { project, conversation: thread, turn }
  }
  async function snapshot(turn: Turn) {
    const message = (
      await domainTransaction(database.applicationPool, (client) =>
        listMessages(client, identity, { conversationId: turn.conversationId, limit: 100 })
      )
    ).items.find((m) => m.id === turn.messageId)
    if (!message) throw new Error('Missing user message')
    const projectRow = await database.pool.query(
      'SELECT project_id FROM project_assistant.turns WHERE id=$1',
      [turn.id]
    )
    const project = ok(await projects.listProjects({ identity, input: { limit: 100 } })).items.find(
      (p) => p.id === projectRow.rows[0]?.project_id
    )
    if (!project) throw new Error('Missing project')
    const input = {
      provider: 'anthropic',
      model: 'fixture-model',
      templateVersion: 'p05-fixture',
      system: 'Test',
      messages: [{ role: 'user', content: message.text }],
      maxOutputTokens: 100
    }
    return SnapshotSchema.parse({
      id: randomUUID(),
      subject: identity.subject,
      projectId: project.id,
      attemptId: turn.attempt.id,
      context: {
        projectId: project.id,
        version: project.contextVersion,
        entries: [],
        actor: identity.subject,
        createdAt: new Date().toISOString(),
        change: { kind: 'initial' }
      },
      memory: { kind: 'degraded', reason: 'unverified', records: [] },
      history: [],
      currentMessage: message,
      plan: null,
      input,
      inputFingerprint: createHash('sha256').update(JSON.stringify(input)).digest('hex'),
      budget: {
        inputTokens: 1000,
        contextTokens: 500,
        countedInputTokens: 10,
        counterVersion: 'fixture'
      }
    })
  }
  return {
    database,
    domain,
    projects,
    hooks,
    conversation,
    queued,
    snapshot,
    close: () => database.close()
  }
}
