import { describe, expect, it } from 'vitest'
import { createTestDatabase } from '../../test-support/project-database.js'
import { applyMigrations } from './apply-migrations.js'
import { migrations } from './migrations.js'
import { openRuntimeDatabase } from './runtime-database.js'

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'runtime additive migration and privilege synchronization',
  () => {
    it('rejects ungranted upgrade relations or excess privileges until grantRuntime converges them idempotently', async () => {
      const db = await createTestDatabase()
      try {
        await applyMigrations(db.pool, migrations.slice(0, 22))
        await db.grantRuntime()
        // Simulate upgrading 022 -> latest without re-running runtime GRANT on newly added tables/views/sequences.
        await applyMigrations(db.pool, migrations)
        await expect(openRuntimeDatabase(db.runtimeUrl)).rejects.toThrow(
          'incorrectly provisioned or migrations not current'
        )

        await db.grantRuntime()
        await db.grantRuntime()
        const granted = await openRuntimeDatabase(db.runtimeUrl)
        await granted.end()

        const role = new URL(db.runtimeUrl).username
        await db.pool.query(
          `REVOKE UPDATE ON TABLE project_assistant.contribution_drafts FROM "${role}"`
        )
        await expect(openRuntimeDatabase(db.runtimeUrl)).rejects.toThrow(
          'incorrectly provisioned or migrations not current'
        )
        await db.grantRuntime()

        await db.pool.query(
          `REVOKE USAGE ON SEQUENCE project_assistant.contribution_reviews_position_seq FROM "${role}"`
        )
        await expect(openRuntimeDatabase(db.runtimeUrl)).rejects.toThrow(
          'incorrectly provisioned or migrations not current'
        )
        await db.grantRuntime()

        await db.pool.query(
          `GRANT DELETE ON TABLE project_assistant.plan_work TO "${role}"`
        )
        await expect(openRuntimeDatabase(db.runtimeUrl)).rejects.toThrow(
          'incorrectly provisioned or migrations not current'
        )
        await db.grantRuntime()

        await db.pool.query(
          "INSERT INTO public.project_assistant_migrations(version,name,checksum) SELECT max(version)+1,'future-additive-table',$1 FROM public.project_assistant_migrations",
          ['b'.repeat(64)]
        )
        const runtime = await openRuntimeDatabase(db.runtimeUrl)
        await runtime.end()
        await db.pool.query(
          "UPDATE public.project_assistant_migrations SET checksum='changed' WHERE version=15"
        )
        await expect(openRuntimeDatabase(db.runtimeUrl)).rejects.toThrow('migrations not current')
      } finally {
        await db.close()
      }
    })
  }
)
