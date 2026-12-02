import { randomBytes, randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  API_PREFIX,
  CapabilitiesSchema,
  OperationSchemas
} from '@orca-cloud/project-assistant-contract'
import { createTestDatabase } from '../test-support/project-database.js'
import {
  createBackendHttpFixture,
  fixtureEnvironment,
  fixtureToken
} from '../test-support/backend-http-fixture.js'
import { applyMigrations } from './postgres/apply-migrations.js'
import { migrations } from './postgres/migrations.js'
import { loadConfig } from './config.js'
import { startServer } from './server.js'

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'production backend migration and lifecycle',
  () => {
    it('refuses an old registry, preserves data on upgrade, and rejects unconfigured generation before queueing', async () => {
      const database = await createTestDatabase()
      let service: Awaited<ReturnType<typeof startServer>> | undefined
      const secret = randomBytes(32).toString('hex'),
        subject = randomUUID()
      const config = { ...loadConfig(fixtureEnvironment(database.runtimeUrl, secret)), port: 0 }
      try {
        await applyMigrations(database.pool, [database.migration])
        await database.grantRuntime()
        await expect(startServer(config)).rejects.toThrow('migrations not current')
        expect(
          (await database.pool.query('SELECT version FROM public.project_assistant_migrations'))
            .rows
        ).toEqual([{ version: 1 }])
        const projectId = randomUUID()
        await database.pool.query(
          `WITH original AS (
             INSERT INTO project_assistant.projects(id, owner_subject, name) VALUES ($1, $2, $3)
             RETURNING id, owner_subject
           ) INSERT INTO project_assistant.project_members(project_id, subject, role)
             SELECT id, owner_subject, 'owner' FROM original`,
          [projectId, subject, 'Preserved from version one']
        )
        await applyMigrations(database.pool, migrations)
        await database.grantRuntime()
        await applyMigrations(database.pool, migrations)
        service = await startServer(config)
        const address = service.server.address()
        if (!address || typeof address === 'string') throw new Error('Expected server')
        const base = `http://127.0.0.1:${address.port}`
        const token = await fixtureToken(secret, subject)
        const call = async (operation: string, input: unknown) => {
          const response = await fetch(`${base}${API_PREFIX}/operations/${operation}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(input)
          })
          return { status: response.status, body: await response.json() }
        }
        const listed = OperationSchemas.listProjects.output.parse(
          (await call('listProjects', {})).body
        )
        expect(listed.items).toMatchObject([{ id: projectId, name: 'Preserved from version one' }])
        expect(
          OperationSchemas.getContext.output.parse(
            (await call('getContext', { projectId: projectId })).body
          )
        ).toMatchObject({ version: 0, entries: [] })
        const conversation = OperationSchemas.createConversation.output.parse(
          (
            await call('createConversation', {
              projectId: projectId,
              requestId: randomUUID(),
              title: 'Disabled model'
            })
          ).body
        )
        expect(
          await call('submitTurn', {
            conversationId: conversation.id,
            requestId: randomUUID(),
            text: 'Cannot queue',
            mode: { kind: 'chat' }
          })
        ).toMatchObject({ status: 501, body: { error: { code: 'unsupported-capability' } } })
        expect((await database.pool.query('SELECT id FROM project_assistant.turns')).rows).toEqual(
          []
        )
        const capabilities = CapabilitiesSchema.parse(
          await (await fetch(`${base}${API_PREFIX}/capabilities`)).json()
        )
        expect(capabilities.model.kind).toBe('unsupported')
        expect(capabilities.memory.kind).toBe('unsupported')
        await Promise.all([service.stop(), service.stop()])
        const final = migrations.at(-1)
        if (!final) throw new Error('Missing migration')
        await database.pool.query(
          "UPDATE public.project_assistant_migrations SET checksum='changed' WHERE version=$1",
          [final.version]
        )
        await expect(startServer(config)).rejects.toThrow('migrations not current')
        await database.pool.query(
          'UPDATE public.project_assistant_migrations SET checksum=$1 WHERE version=$2',
          [final.checksum, final.version]
        )
        expect(
          (
            await database.pool.query(
              'SELECT version FROM public.project_assistant_migrations ORDER BY version'
            )
          ).rows.map((row) => row.version)
        ).toEqual(migrations.map((migration) => migration.version))
        service = await startServer(config)
        await service.stop()
      } finally {
        await service?.stop()
        await database.close()
      }
    }, 10000)

    it('serves reads during a worker outage and resumes queued generation after recovery', async () => {
      const fixture = await createBackendHttpFixture()
      try {
        await fixture.database.pool.query(
          'ALTER TABLE project_assistant.generation_attempts RENAME TO unavailable_attempts'
        )
        await expect.poll(fixture.didWorkerFail, { timeout: 5000 }).toBe(true)
        expect((await fixture.call('listProjects', {})).status).toBe(200)
        await fixture.database.pool.query(
          'ALTER TABLE project_assistant.unavailable_attempts RENAME TO generation_attempts'
        )
        const project = OperationSchemas.createProject.output.parse(
          (
            await fixture.call('createProject', {
              name: 'Worker recovery',
              requestId: randomUUID()
            })
          ).body
        )
        const room = OperationSchemas.createConversation.output.parse(
          (
            await fixture.call('createConversation', {
              projectId: project.id,
              title: 'Recovered room',
              requestId: randomUUID()
            })
          ).body
        )
        const turn = OperationSchemas.submitTurn.output.parse(
          (
            await fixture.call('submitTurn', {
              conversationId: room.id,
              text: 'Continue after recovery',
              mode: { kind: 'chat' },
              requestId: randomUUID()
            })
          ).body
        )
        await expect
          .poll(
            async () =>
              OperationSchemas.getTurn.output.parse(
                (await fixture.call('getTurn', { turnId: turn.id })).body
              ).attempt.state.kind,
            { timeout: 10_000 }
          )
          .toBe('completed')
      } finally {
        await fixture.close()
      }
    })

    it('blocks archive during generation, aborts all workers and releases runtime connections on stop', async () => {
      const fixture = await createBackendHttpFixture()
      try {
        fixture.setModelMode('hang')
        const project = OperationSchemas.createProject.output.parse(
          (await fixture.call('createProject', { requestId: randomUUID(), name: 'Shutdown test' }))
            .body
        )
        const conversation = OperationSchemas.createConversation.output.parse(
          (
            await fixture.call('createConversation', {
              projectId: project.id,
              requestId: randomUUID(),
              title: 'Wait for cancellation'
            })
          ).body
        )
        await fixture.call('patchContext', {
          projectId: project.id,
          requestId: randomUUID(),
          expectedVersion: 0,
          patch: [
            {
              kind: 'add',
              category: 'constraint',
              text: 'Saved before stopping',
              source: { kind: 'manual' }
            }
          ]
        })
        const turn = OperationSchemas.submitTurn.output.parse(
          (
            await fixture.call('submitTurn', {
              conversationId: conversation.id,
              requestId: randomUUID(),
              text: 'Wait here',
              mode: { kind: 'chat' }
            })
          ).body
        )
        await expect
          .poll(
            async () =>
              OperationSchemas.getTurn.output.parse(
                (await fixture.call('getTurn', { turnId: turn.id })).body
              ).attempt.state.kind === 'streaming',
            {
              timeout: 10000
            }
          )
          .toBe(true)
        expect(
          await fixture.call('updateProject', {
            projectId: project.id,
            requestId: randomUUID(),
            expectedRevision: 1,
            change: { kind: 'archive' }
          })
        ).toMatchObject({ status: 409, body: { error: { code: 'active-turn' } } })
        expect(
          OperationSchemas.getTurn.output.parse(
            (await fixture.call('getTurn', { turnId: turn.id })).body
          ).attempt.state.kind
        ).toBe('streaming')
        await Promise.all([fixture.service.stop(), fixture.service.stop()])
        expect(fixture.service.server.listening).toBe(false)
        const role = new URL(fixture.database.runtimeUrl).username
        // pool.end() initiates client disconnects before PostgreSQL removes their activity rows.
        await expect
          .poll(
            async () =>
              Number(
                (
                  await fixture.database.pool.query(
                    'SELECT count(*) FROM pg_stat_activity WHERE usename=$1',
                    [role]
                  )
                ).rows[0]?.count
              ),
            { timeout: 5000 }
          )
          .toBe(0)
        expect(
          (
            await fixture.database.pool.query(
              'SELECT payload FROM project_assistant.context_versions WHERE project_id=$1 AND version=1',
              [project.id]
            )
          ).rows
        ).toHaveLength(1)
      } finally {
        await fixture.close()
      }
    }, 15000)
  }
)
