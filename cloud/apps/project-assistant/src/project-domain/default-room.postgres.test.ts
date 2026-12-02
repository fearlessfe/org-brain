import { randomUUID } from 'node:crypto'
import {
  IdentitySchema,
  ProjectIdSchema,
  type Result
} from '@orca-cloud/project-assistant-contract'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase } from '../../test-support/project-database.js'
import { createProjectDomain } from './project-domain.js'
import { applyMigrations } from '../postgres/apply-migrations.js'
import { migrations } from '../postgres/migrations.js'
import { createGenerationDomain } from '../generation/generation-domain.js'

function ok<T>(result: Result<T>): T {
  if (result.kind === 'error') throw new Error(result.error.code)
  return result.value
}
const identity = IdentitySchema.parse({
  kind: 'project-assistant-user',
  issuer: 'http://localhost/auth/v1',
  subject: randomUUID()
})

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)('workspace default room', () => {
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

  it('creates exactly one General discussion with the workspace, including concurrent retries', async () => {
    const input = { name: 'Team workspace', requestId: randomUUID() }
    const results = await Promise.all(
      Array.from({ length: 4 }, () => domain.createProject({ identity, input }))
    )
    const first = results[0]
    if (!first) throw new Error('Missing creation result')
    const project = ok(first)
    for (const result of results) expect(ok(result).id).toBe(project.id)
    const rooms = ok(await domain.listConversations({ identity, input: { projectId: project.id } }))
    expect(rooms.items).toHaveLength(2)
    const general = rooms.items.find((room) => room.title === 'General')
    expect(general?.title).toBe('General')
    const participants = await database.pool.query(
      "SELECT assistant_id FROM project_assistant.conversation_participants WHERE conversation_id=$1 AND kind='assistant'",
      [general?.id]
    )
    expect(participants.rows).toEqual([{ assistant_id: `project-assistant:${project.id}` }])
  })

  it('inherits membership for new members, keeps other conversations private, and denies revoked members', async () => {
    const project = ok(
      await domain.createProject({
        identity,
        input: { name: 'Membership', requestId: randomUUID() }
      })
    )
    const rooms = ok(await domain.listConversations({ identity, input: { projectId: project.id } }))
    const general = rooms.items.find((room) => room.title === 'General')
    expect(general).toBeDefined()
    if (!general) throw new Error('Default room missing')
    await domain.createConversation({
      identity,
      input: { projectId: project.id, title: 'Separate discussion', requestId: randomUUID() }
    })
    const member = IdentitySchema.parse({ ...identity, subject: randomUUID() })
    const list = () =>
      domain.listConversations({ identity: member, input: { projectId: project.id } })
    const read = () =>
      domain.listMessages({ identity: member, input: { conversationId: general.id } })
    expect(await read()).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    await database.pool.query(
      "INSERT INTO project_assistant.project_members(project_id, subject, role) VALUES ($1, $2, 'member')",
      [project.id, member.subject]
    )
    expect(ok(await list()).items.map((room) => room.title)).toEqual(['Workspace agent', 'General'])
    expect(ok(await read()).items).toEqual([])
    const generation = createGenerationDomain({ pool: database.applicationPool })
    ok(
      await generation.submitTurn({
        identity: member,
        input: {
          conversationId: general.id,
          requestId: randomUUID(),
          text: 'Hello everyone',
          mode: { kind: 'chat' }
        }
      })
    )
    expect(
      ok(await domain.listMessages({ identity, input: { conversationId: general.id } })).items
    ).toMatchObject([{ text: 'Hello everyone', author: { kind: 'user', subject: member.subject } }])
    await database.pool.query(
      "UPDATE project_assistant.project_members SET status = 'revoked' WHERE project_id = $1 AND subject = $2",
      [project.id, member.subject]
    )
    expect(await read()).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    expect(await list()).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    await database.pool.query(
      "UPDATE project_assistant.project_members SET status = 'active' WHERE project_id = $1 AND subject = $2",
      [project.id, member.subject]
    )
    expect(ok(await read()).items).toHaveLength(1)
  })

  it('rolls back the room with a failed workspace transaction', async () => {
    const failing = createProjectDomain({
      pool: database.applicationPool,
      assertProjectCanArchive: async () => {},
      recordChange: async () => {
        throw new Error('Notification write failed')
      }
    })
    const input = { name: `Rollback ${randomUUID()}`, requestId: randomUUID() }
    expect(await failing.createProject({ identity, input })).toMatchObject({ kind: 'error' })
    const projects = ok(await domain.listProjects({ identity, input: {} }))
    expect(projects.items.some((project) => project.name === input.name)).toBe(false)
    expect(
      (
        await database.pool.query(`SELECT c.id FROM project_assistant.conversations c
      LEFT JOIN project_assistant.projects p ON p.id = c.project_id WHERE p.id IS NULL`)
      ).rows
    ).toEqual([])
    const project = ok(await domain.createProject({ identity, input }))
    expect(
      ok(await domain.listConversations({ identity, input: { projectId: project.id } })).items
    ).toHaveLength(2)
  })

  it('backfills existing workspaces without replacing their discussions and upgrades only once', async () => {
    const previous = await createTestDatabase()
    try {
      await applyMigrations(
        previous.pool,
        migrations.filter((migration) => migration.version < 10)
      )
      const projectId = ProjectIdSchema.parse(randomUUID())
      const originalId = randomUUID()
      await previous.pool.query(
        `WITH project AS (
           INSERT INTO project_assistant.projects(id,owner_subject,name) VALUES($1,$2,'Existing') RETURNING id
         ), member AS (
           INSERT INTO project_assistant.project_members(project_id,subject,role) SELECT id,$2,'owner' FROM project RETURNING project_id
         ), original AS (
           INSERT INTO project_assistant.conversations(id,project_id,title,thread_id,resource_id)
           SELECT $3::uuid,project_id,'Original','project-assistant:thread:' || $3::uuid::text,'project-assistant:conversation:' || $3::uuid::text FROM member
           RETURNING id, project_id
         )
         INSERT INTO project_assistant.conversation_participants(id,conversation_id,project_id,kind,subject)
         SELECT gen_random_uuid(), id, project_id, 'user', $2 FROM original`,
        [projectId, identity.subject, originalId]
      )
      const oldDomain = createProjectDomain({
        pool: previous.applicationPool,
        assertProjectCanArchive: async () => {}
      })
      await previous.migrate()
      await previous.migrate()
      const rooms = ok(await oldDomain.listConversations({ identity, input: { projectId } }))
      expect(rooms.items.map((room) => room.title)).toEqual([
        'Workspace agent',
        'Original',
        'General'
      ])
      expect(rooms.items[1]?.id).toBe(originalId)
      await expect(
        previous.pool.query(
          `INSERT INTO project_assistant.conversations(id, project_id, title, thread_id, resource_id, is_general)
        VALUES ($1::uuid, $2, 'Duplicate', $1::uuid::text, $1::uuid::text, true)`,
          [randomUUID(), projectId]
        )
      ).rejects.toMatchObject({ code: '23505' })
    } finally {
      await previous.close()
    }
  })
})
