import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase } from '../../test-support/project-database.js'
import {
  contextMigrations,
  contextIdentity as identity,
  contextOk as ok
} from '../../test-support/project-context-database.js'
import { applyMigrations } from '../postgres/apply-migrations.js'
import { createProjectDomain } from '../project-domain/project-domain.js'
import { createContextDomain } from './context-domain.js'

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'P06 context migration upgrade',
  () => {
    let database: Awaited<ReturnType<typeof createTestDatabase>>
    beforeAll(async () => {
      database = await createTestDatabase()
    })
    afterAll(async () => {
      await database?.close()
    })
    it('backfills preexisting projects and reapplies the actual migration registry without data loss', async () => {
      await applyMigrations(database.pool, [database.migration])
      await database.grantRuntime()
      const projects = createProjectDomain({
        pool: database.applicationPool,
        assertProjectCanArchive: async () => {}
      })
      const project = ok(
        await projects.createProject({
          identity,
          input: { requestId: randomUUID(), name: 'Before P06' }
        })
      )
      await applyMigrations(database.pool, contextMigrations())
      await database.grantRuntime()
      const contexts = createContextDomain({ pool: database.applicationPool })
      const initial = ok(await contexts.getContext({ identity, input: { projectId: project.id } }))
      expect(initial).toMatchObject({
        projectId: project.id,
        version: 0,
        actor: identity.subject,
        entries: []
      })
      await applyMigrations(database.pool, contextMigrations())
      expect(ok(await contexts.getContext({ identity, input: { projectId: project.id } }))).toEqual(
        initial
      )
      expect(
        (
          await database.pool.query(
            'SELECT version FROM public.project_assistant_migrations ORDER BY version'
          )
        ).rows.map((row) => row.version)
      ).toEqual(contextMigrations().map((migration) => migration.version))
    })
  }
)
