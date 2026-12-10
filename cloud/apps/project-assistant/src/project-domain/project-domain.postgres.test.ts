import { randomUUID } from 'node:crypto'
import {
  API_PREFIX,
  canonicalCloneKey,
  deriveRepositoryName,
  IdentitySchema,
  OperationSchemas,
  ProjectSchema,
  type Result
} from '@orca-cloud/project-assistant-contract'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createProjectDomainRoutes } from '../http/project-domain-routes.js'
import { createTestDatabase } from '../../test-support/project-database.js'
import { createProjectDomain } from './project-domain.js'
import { fail } from './domain-error.js'
import { listConversations } from './conversations.js'

const identity = IdentitySchema.parse({
  kind: 'project-assistant-user',
  issuer: 'http://localhost/auth/v1',
  subject: randomUUID()
})
const other = IdentitySchema.parse({ ...identity, subject: randomUUID() })
function ok<T>(result: Result<T>): T {
  if (result.kind === 'error') throw new Error(result.error.code)
  return result.value
}
const requestId = () => randomUUID()

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'P02 real PostgreSQL project domain',
  () => {
    let database: Awaited<ReturnType<typeof createTestDatabase>>
    let domain: ReturnType<typeof createProjectDomain>
    let activeTurn = false
    beforeAll(async () => {
      database = await createTestDatabase()
      await database.migrate()
      domain = createProjectDomain({
        pool: database.applicationPool,
        assertProjectCanArchive: async ({ client }) => {
          await client.query('SELECT 1')
          if (activeTurn) fail('active-turn')
        }
      })
    })
    afterAll(async () => {
      await database?.close()
    })
    const create = (name: string) =>
      domain.createProject({ identity, input: { requestId: requestId(), name } }).then(ok)

    it('allows project readers to overlap while a membership change still requires exclusive access', async () => {
      const project = await create('Concurrent readers')
      const first = await database.applicationPool.connect()
      const second = await database.applicationPool.connect()
      try {
        await first.query('BEGIN')
        await second.query('BEGIN')
        await second.query("SET LOCAL lock_timeout='1s'")
        const page = OperationSchemas.listConversations.input.parse({ projectId: project.id })
        await listConversations(first, identity, page)
        await listConversations(second, identity, page)
        await expect(
          second.query('SELECT id FROM project_assistant.projects WHERE id=$1 FOR UPDATE NOWAIT', [
            project.id
          ])
        ).rejects.toMatchObject({ code: '55P03' })
      } finally {
        await first.query('ROLLBACK')
        await second.query('ROLLBACK')
        first.release()
        second.release()
      }
    })

    it('runs with a non-owner role that cannot alter tables or migrate', async () => {
      const role = await database.applicationPool.query(
        'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user'
      )
      expect(role.rows).toEqual([{ rolsuper: false, rolbypassrls: false }])
      await expect(
        database.applicationPool.query(
          'ALTER TABLE project_assistant.projects ADD COLUMN forbidden text'
        )
      ).rejects.toMatchObject({ code: '42501' })
      await expect(
        database.applicationPool.query(
          "UPDATE public.project_assistant_migrations SET name='forbidden'"
        )
      ).rejects.toMatchObject({ code: '42501' })
    })

    it('creates a standalone project with exactly its owner, preserves original creation on concurrent retries', async () => {
      const input = {
        requestId: requestId(),
        name: 'No repository required',
        description: 'Independent project'
      }
      const results = await Promise.all(
        Array.from({ length: 8 }, () => domain.createProject({ identity, input }))
      )
      const project = ok(
        results[0] ?? {
          kind: 'error',
          error: { code: 'service-unavailable', message: 'missing', retryable: false }
        }
      )
      for (const result of results) expect(ok(result)).toEqual(project)
      const members = await database.pool.query(
        'SELECT subject, role, status FROM project_assistant.project_members WHERE project_id = $1',
        [project.id]
      )
      expect(members.rows).toEqual([{ subject: identity.subject, role: 'owner', status: 'active' }])
      expect(
        await domain.createProject({ identity, input: { ...input, name: 'Different input' } })
      ).toMatchObject({ kind: 'error', error: { code: 'idempotency-conflict' } })
      expect(
        await domain.createConversation({
          identity,
          input: { requestId: input.requestId, projectId: project.id, title: 'Reused action key' }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'idempotency-conflict' } })
    })

    it('shares repository locations with active members and preserves concurrent owner edits', async () => {
      const project = await create('Team repositories')
      const member = IdentitySchema.parse({ ...other, subject: randomUUID() })
      await database.pool.query(
        "INSERT INTO project_assistant.project_members(project_id, subject, role) VALUES ($1, $2, 'member')",
        [project.id, member.subject]
      )
      const repositories = [
        'https://git.example.org/team/frontend.git',
        'ssh://git@git.example.org/team/api.git'
      ]
      const input = {
        projectId: project.id,
        expectedRevision: project.revision,
        requestId: requestId(),
        change: { kind: 'repositories' as const, repositories }
      }
      ok(await domain.updateProject({ identity, input }))
      expect(
        await domain.updateProject({
          identity,
          input: {
            ...input,
            requestId: requestId(),
            change: { kind: 'repositories', repositories: [] }
          }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'version-conflict' } })
      expect(
        ok(await domain.listProjects({ identity: member, input: { includeRepositories: true } }))
          .items
      ).toMatchObject([{ repositories }])
      expect(
        ok(await domain.listProjects({ identity: member, input: {} })).items[0]
      ).not.toHaveProperty('repositories')
      expect(
        await domain.updateProject({
          identity: member,
          input: { ...input, requestId: requestId(), expectedRevision: 2 }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      await database.pool.query(
        "UPDATE project_assistant.project_members SET status='revoked' WHERE project_id=$1 AND subject=$2",
        [project.id, member.subject]
      )
      expect(
        ok(await domain.listProjects({ identity: member, input: { includeRepositories: true } }))
          .items
      ).toEqual([])
    })

    it('keeps pagination stable through renames, and binds cursors to the authenticated account', async () => {
      const account = IdentitySchema.parse({ ...identity, subject: randomUUID() })
      const projects = []
      for (let i = 0; i < 4; i++)
        projects.push(
          ok(
            await domain.createProject({
              identity: account,
              input: { requestId: requestId(), name: `Page ${i}` }
            })
          )
        )
      const first = ok(await domain.listProjects({ identity: account, input: { limit: 2 } }))
      expect(first.items.map((p) => p.id)).toEqual(projects.slice(0, 2).map((p) => p.id))
      const project = projects[0]
      if (!project || !first.nextCursor) throw new Error('Missing paging fixture')
      ok(
        await domain.updateProject({
          identity: account,
          input: {
            requestId: requestId(),
            projectId: project.id,
            expectedRevision: 1,
            change: { kind: 'rename', name: 'Renamed' }
          }
        })
      )
      ok(
        await domain.createProject({
          identity: account,
          input: { requestId: requestId(), name: 'After the first page' }
        })
      )
      const second = ok(
        await domain.listProjects({
          identity: account,
          input: { limit: 2, cursor: first.nextCursor }
        })
      )
      expect(second.items.map((p) => p.id)).toEqual(projects.slice(2).map((p) => p.id))
      expect(second.nextCursor).toBeNull()
      expect(
        await domain.listProjects({ identity: other, input: { cursor: first.nextCursor } })
      ).toMatchObject({ kind: 'error', error: { code: 'invalid-input' } })
    })

    it('enforces revision, archive and active-turn guards in the transaction', async () => {
      const project = await create('Lifecycle')
      const update = {
        requestId: requestId(),
        projectId: project.id,
        expectedRevision: 1,
        change: { kind: 'archive' } as const
      }
      activeTurn = true
      expect(await domain.updateProject({ identity, input: update })).toMatchObject({
        kind: 'error',
        error: { code: 'active-turn' }
      })
      activeTurn = false
      expect(ok(await domain.updateProject({ identity, input: update }))).toMatchObject({
        status: 'archived',
        revision: 2
      })
      expect(ok(await domain.updateProject({ identity, input: update }))).toMatchObject({
        status: 'archived',
        revision: 2
      })
      expect(
        await domain.createConversation({
          identity,
          input: { requestId: requestId(), projectId: project.id, title: 'Blocked' }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'project-archived' } })
      expect(
        await domain.updateProject({
          identity,
          input: { ...update, requestId: requestId(), change: { kind: 'restore' } }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'version-conflict', currentVersion: 2 } })
      expect(
        ok(
          await domain.updateProject({
            identity,
            input: {
              ...update,
              requestId: requestId(),
              expectedRevision: 2,
              change: { kind: 'restore' }
            }
          })
        )
      ).toMatchObject({ status: 'active', revision: 3 })
      expect(
        ok(
          await domain.createConversation({
            identity,
            input: { requestId: requestId(), projectId: project.id, title: 'Restored' }
          })
        )
      ).toMatchObject({ projectId: project.id })
    })

    it('isolates accounts and rejects revoked membership including stored idempotency responses', async () => {
      const input = { requestId: requestId(), name: 'Protected' }
      const project = ok(await domain.createProject({ identity, input }))
      expect(
        await domain.listConversations({ identity: other, input: { projectId: project.id } })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      expect(
        await domain.updateProject({
          identity: other,
          input: {
            requestId: requestId(),
            projectId: project.id,
            expectedRevision: 1,
            change: { kind: 'rename', name: 'Attack' }
          }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      await database.pool.query(
        "UPDATE project_assistant.project_members SET status = 'revoked' WHERE project_id = $1",
        [project.id]
      )
      expect(await domain.createProject({ identity, input })).toMatchObject({
        kind: 'error',
        error: { code: 'not-found' }
      })
      expect(
        ok(await domain.listProjects({ identity, input: {} })).items.some(
          (item) => item.id === project.id
        )
      ).toBe(false)
    })

    it('creates a stable shared thread and only the server-selected human and assistant', async () => {
      const project = await create('Thread')
      const input = { requestId: requestId(), projectId: project.id, title: 'Discussion' }
      const conversation = ok(await domain.createConversation({ identity, input }))
      expect(ok(await domain.createConversation({ identity, input }))).toEqual(conversation)
      expect(conversation.threadId).toBe(`project-assistant:thread:${conversation.id}`)
      expect(conversation.resourceId).toBe(`project-assistant:conversation:${conversation.id}`)
      const participants = await database.pool.query(
        'SELECT kind, subject, assistant_id FROM project_assistant.conversation_participants WHERE conversation_id = $1 ORDER BY kind',
        [conversation.id]
      )
      expect(participants.rows).toEqual([
        {
          kind: 'assistant',
          subject: null,
          assistant_id: `project-assistant:room:${conversation.id}`
        },
        { kind: 'user', subject: identity.subject, assistant_id: null }
      ])
      const next = ok(
        await domain.createConversation({
          identity,
          input: { ...input, requestId: requestId(), title: 'Next' }
        })
      )
      const roomAgents = await database.pool.query(
        "SELECT conversation_id,assistant_id FROM project_assistant.conversation_participants WHERE conversation_id IN ($1,$2) AND kind='assistant' ORDER BY CASE WHEN conversation_id=$1 THEN 0 ELSE 1 END",
        [conversation.id, next.id]
      )
      expect(roomAgents.rows).toEqual([
        {
          conversation_id: conversation.id,
          assistant_id: `project-assistant:room:${conversation.id}`
        },
        { conversation_id: next.id, assistant_id: `project-assistant:room:${next.id}` }
      ])
      const firstPage = ok(
        await domain.listConversations({ identity, input: { projectId: project.id, limit: 2 } })
      )
      expect(firstPage.items.map((item) => item.title)).toEqual(['Workspace agent', 'General'])
      if (!firstPage.nextCursor) throw new Error('Missing cursor')
      const anotherProject = await create('Other project')
      expect(
        await domain.listConversations({
          identity,
          input: { projectId: anotherProject.id, cursor: firstPage.nextCursor }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'invalid-input' } })
      expect(
        ok(
          await domain.listConversations({
            identity,
            input: { projectId: project.id, cursor: firstPage.nextCursor }
          })
        ).items.map((item) => item.id)
      ).toEqual([conversation.id, next.id])
    })

    it('HTTP routes reject forged authors/participants and use only middleware identity', async () => {
      const routes = createProjectDomainRoutes({
        domain,
        authBoundary: async (c, next) => {
          c.set('identity', identity)
          await next()
        }
      })
      const app = new Hono().route('/', routes)
      const post = (operation: string, input: unknown) =>
        app.request(`${API_PREFIX}/operations/${operation}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(input)
        })
      expect(
        (
          await post('createProject', {
            requestId: requestId(),
            name: 'Forged',
            owner: other.subject
          })
        ).status
      ).toBe(400)
      const response = await post('createProject', { requestId: requestId(), name: 'Via route' })
      expect(response.status).toBe(200)
      const project = OperationSchemas.createProject.output.parse(await response.json())
      expect(project.owner).toBe(identity.subject)
      expect(
        (
          await post('createConversation', {
            requestId: requestId(),
            projectId: project.id,
            title: 'No extra participant',
            participants: [other.subject]
          })
        ).status
      ).toBe(400)
      expect(
        (await post('addParticipant', { projectId: project.id, subject: other.subject })).status
      ).toBe(404)
      expect(
        (
          await post('submitTurn', {
            conversationId: randomUUID(),
            requestId: requestId(),
            text: 'Not P02',
            mode: { kind: 'chat' }
          })
        ).status
      ).toBe(404)
    })

    it('AC-1: keeps repository_items and repositories synchronized across legacy SQL updates and structured API edits', async () => {
      const project = await create('Catalog migration')
      const member = IdentitySchema.parse({ ...other, subject: randomUUID() })
      await database.pool.query(
        "INSERT INTO project_assistant.project_members(project_id, subject, role) VALUES ($1, $2, 'member')",
        [project.id, member.subject]
      )

      const sqlChecks: ReadonlyArray<readonly [string, string, string]> = [
        ['https://GitHub.com:443/Acme/Mobile.git', 'github.com/acme/mobile', 'Mobile'],
        ['ssh://git@github.com:22/Acme/Mobile/', 'github.com/acme/mobile', 'Mobile'],
        ['git@gitlab.com:Group/Sub/Web.git', 'gitlab.com/group/sub/web', 'Web'],
        [
          'ssh://git@git.example.org:2222/Team/Core-Api.git',
          'ssh://git.example.org:2222/Team/Core-Api',
          'Core-Api'
        ],
        ['https://éxample.com/Org/Repo.git', 'xn--xample-9ua.com/Org/Repo', 'Repo'],
        [
          'https://git.example.org/Org/../Team/仓库.git',
          'git.example.org/Team/%E4%BB%93%E5%BA%93',
          '%E4%BB%93%E5%BA%93'
        ],
        ['https://git.example.org/Team/a^b.git', 'git.example.org/Team/a%5Eb', 'a%5Eb'],
        ['ssh://git@Git.Éx.org/A/./b/../Core.git', 'git.%c3%89x.org/A/Core', 'Core']
      ]
      // Shared vectors: the legacy-write trigger and TS must agree or metadata is lost.
      for (const [url, ck, name] of sqlChecks) {
        const res = await database.pool.query<{ ck: string; name: string }>(
          'SELECT project_assistant.canonical_clone_key($1) AS ck, project_assistant.derive_repository_name($1) AS name',
          [url]
        )
        expect(res.rows[0]).toEqual({ ck, name })
        expect(canonicalCloneKey(url)).toBe(ck)
        expect(deriveRepositoryName(url)).toBe(name)
      }

      const initial = ok(
        await domain.updateProjectRepositoryItems({
          identity,
          input: {
            projectId: project.id,
            requestId: requestId(),
            expectedRevision: project.revision,
            items: [
              {
                repositoryUrl: 'https://github.com/Acme/Mobile.git',
                name: 'Mobile Client',
                description: 'Primary mobile app',
                defaultBranch: 'main',
                roleHint: 'mobile'
              },
              {
                repositoryUrl: 'ssh://git@git.example.org/Team/Backend.git',
                description: 'Core API'
              }
            ]
          }
        })
      )
      expect(initial.revision).toBe(2)
      expect(initial.items).toHaveLength(2)
      const mobileId = initial.items[0]!.repositoryId
      expect(initial.items[0]).toMatchObject({
        repositoryId: mobileId,
        canonicalCloneKey: 'github.com/acme/mobile',
        name: 'Mobile Client',
        description: 'Primary mobile app',
        defaultBranch: 'main',
        roleHint: 'mobile'
      })
      expect(initial.items[1]).toMatchObject({
        canonicalCloneKey: 'git.example.org/Team/Backend',
        name: 'Backend',
        description: 'Core API'
      })

      expect(
        ok(
          await domain.listProjectRepositories({
            identity: member,
            input: { projectId: project.id }
          })
        )
      ).toEqual(initial)
      expect(
        await domain.updateProjectRepositoryItems({
          identity: member,
          input: {
            projectId: project.id,
            requestId: requestId(),
            expectedRevision: initial.revision,
            items: []
          }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })

      // Legacy flat URL update reconciles into repository_items after projects.repositories column is dropped.
      ok(
        await domain.updateProject({
          identity,
          input: {
            projectId: project.id,
            requestId: requestId(),
            expectedRevision: initial.revision,
            change: {
              kind: 'repositories',
              repositories: [
                'ssh://git@github.com/acme/mobile.git',
                'https://git.example.org/Team/Docs.git'
              ]
            }
          }
        })
      )
      const afterOldNode = ok(
        await domain.listProjectRepositories({ identity, input: { projectId: project.id } })
      )
      expect(afterOldNode.revision).toBe(3)
      expect(afterOldNode.items).toHaveLength(2)
      expect(afterOldNode.items[0]).toEqual({
        repositoryId: mobileId,
        repositoryUrl: 'ssh://git@github.com/acme/mobile.git',
        canonicalCloneKey: 'github.com/acme/mobile',
        name: 'Mobile Client',
        description: 'Primary mobile app',
        defaultBranch: 'main',
        roleHint: 'mobile'
      })
      expect(afterOldNode.items[1]).toMatchObject({
        repositoryUrl: 'https://git.example.org/Team/Docs.git',
        canonicalCloneKey: 'git.example.org/Team/Docs',
        name: 'Docs',
        description: ''
      })

      // Changing repositoryUrl while keeping repositoryId preserves identity and recomputes canonicalCloneKey.
      const moved = ok(
        await domain.updateProjectRepositoryItems({
          identity,
          input: {
            projectId: project.id,
            requestId: requestId(),
            expectedRevision: afterOldNode.revision,
            items: [
              {
                repositoryId: mobileId,
                repositoryUrl: 'https://github.com/Acme/Mobile-V2.git',
                name: 'Mobile Client',
                description: 'Migrated mobile repo',
                defaultBranch: 'main',
                roleHint: 'mobile'
              }
            ]
          }
        })
      )
      expect(moved.items).toEqual([
        {
          repositoryId: mobileId,
          repositoryUrl: 'https://github.com/Acme/Mobile-V2.git',
          canonicalCloneKey: 'github.com/acme/mobile-v2',
          name: 'Mobile Client',
          description: 'Migrated mobile repo',
          defaultBranch: 'main',
          roleHint: 'mobile'
        }
      ])

      // Reject duplicate canonicalCloneKey.
      expect(
        await domain.updateProjectRepositoryItems({
          identity,
          input: {
            projectId: project.id,
            requestId: requestId(),
            expectedRevision: moved.revision,
            items: [
              { repositoryUrl: 'https://github.com/Acme/Mobile-V2.git', description: '' },
              { repositoryUrl: 'ssh://git@github.com/acme/mobile-v2', description: '' }
            ]
          }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'invalid-input' } })

      // Old clients calling listProjects still receive strict ProjectSchema without repository_items.
      const listed = ok(await domain.listProjects({ identity, input: {} }))
      const listedWithRepos = ok(
        await domain.listProjects({ identity, input: { includeRepositories: true } })
      )
      const matched = listed.items.find((item) => item.id === project.id)
      const matchedWithRepos = listedWithRepos.items.find((item) => item.id === project.id)
      expect(ProjectSchema.parse(matched)).not.toHaveProperty('repositoryItems')
      expect(ProjectSchema.parse(matchedWithRepos)).toMatchObject({
        repositories: ['https://github.com/Acme/Mobile-V2.git']
      })
    })
  }
)
