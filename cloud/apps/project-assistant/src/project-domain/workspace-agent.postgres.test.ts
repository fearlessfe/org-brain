import { randomUUID } from 'node:crypto'
import {
  IdentitySchema,
  isWorkspaceAgentConversation,
  type Result
} from '@orca-cloud/project-assistant-contract'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase } from '../../test-support/project-database.js'
import { applyMigrations } from '../postgres/apply-migrations.js'
import { migrations } from '../postgres/migrations.js'
import { createProjectDomain } from './project-domain.js'

function ok<T>(result: Result<T>): T {
  if (result.kind === 'error') throw new Error(result.error.code)
  return result.value
}
const identity = IdentitySchema.parse({
  kind: 'project-assistant-user',
  issuer: 'http://localhost/auth/v1',
  subject: randomUUID()
})

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)('workspace cloud agent', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>
  let domain: ReturnType<typeof createProjectDomain>
  beforeAll(async () => {
    database = await createTestDatabase()
    await database.migrate()
    domain = createProjectDomain({
      pool: database.applicationPool,
      assertProjectCanArchive: async () => {}
    })
  })
  afterAll(async () => database?.close())

  it('keeps one dedicated agent and General through concurrent creation retries and paginates both', async () => {
    const input = { name: 'Cloud workspace', requestId: randomUUID() }
    const results = await Promise.all(
      Array.from({ length: 4 }, () => domain.createProject({ identity, input }))
    )
    const first = results[0]
    if (!first) throw new Error('Missing project')
    const project = ok(first)
    expect(results.every((result) => ok(result).id === project.id)).toBe(true)
    const page = ok(
      await domain.listConversations({ identity, input: { projectId: project.id, limit: 1 } })
    )
    const agent = page.items[0]
    if (!agent || !page.nextCursor) throw new Error('Missing agent or cursor')
    expect(isWorkspaceAgentConversation(agent)).toBe(true)
    expect(
      ok(
        await domain.listConversations({
          identity,
          input: { projectId: project.id, cursor: page.nextCursor }
        })
      ).items.map((room) => room.title)
    ).toEqual(['General'])
    const impostor = ok(
      await domain.createConversation({
        identity,
        input: { projectId: project.id, requestId: randomUUID(), title: 'Workspace agent' }
      })
    )
    expect(isWorkspaceAgentConversation(impostor)).toBe(false)
    const participants = await database.pool.query(
      "SELECT assistant_id FROM project_assistant.conversation_participants WHERE conversation_id=$1 AND kind='assistant'",
      [agent.id]
    )
    expect(participants.rows).toEqual([
      { assistant_id: `project-assistant:workspace-agent:${project.id}` }
    ])
    const foreign = IdentitySchema.parse({ ...identity, subject: randomUUID() })
    expect(
      await domain.listMessages({ identity: foreign, input: { conversationId: agent.id } })
    ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
  })

  it('pins a backfilled agent before all existing rooms without replacing their history', async () => {
    const old = await createTestDatabase()
    try {
      await applyMigrations(
        old.pool,
        migrations.filter((migration) => migration.version < 11)
      )
      await old.grantRuntime()
      const previous = createProjectDomain({
        pool: old.applicationPool,
        assertProjectCanArchive: async () => {}
      })
      const project = ok(
        await previous.createProject({
          identity,
          input: { name: 'Existing', requestId: randomUUID() }
        })
      )
      const {
        rows: [general]
      } = await old.pool.query<{ id: string }>(
        'SELECT id FROM project_assistant.conversations WHERE project_id=$1 AND is_general',
        [project.id]
      )
      for (let index = 0; index < 51; index++) {
        ok(
          await previous.createConversation({
            identity,
            input: { projectId: project.id, title: `Room ${index}`, requestId: randomUUID() }
          })
        )
      }
      await old.migrate()
      await old.migrate()
      const rooms = ok(
        await previous.listConversations({ identity, input: { projectId: project.id, limit: 1 } })
      )
      expect(rooms.items[0] && isWorkspaceAgentConversation(rooms.items[0])).toBe(true)
      expect(
        (
          await old.pool.query('SELECT id FROM project_assistant.conversations WHERE id=$1', [
            general?.id
          ])
        ).rows
      ).toHaveLength(1)
      expect(
        (
          await old.pool.query(
            'SELECT id FROM project_assistant.conversations WHERE project_id=$1 AND is_workspace_agent',
            [project.id]
          )
        ).rows
      ).toHaveLength(1)
    } finally {
      await old.close()
    }
  })
})
