import { describe, expect, it } from 'vitest'
import { createTestDatabase } from '../../test-support/project-database.js'
import { openRuntimeDatabase } from './runtime-database.js'

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'runtime additive migration compatibility',
  () => {
    it('validates every known migration while tolerating a later additive registry entry', async () => {
      const db = await createTestDatabase()
      try {
        await db.migrate()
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
