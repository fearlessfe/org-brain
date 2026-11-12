import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { applyMigrations } from '../postgres/apply-migrations.js'
import { createTestDatabase } from '../../test-support/project-database.js'

function migration(version: number, sql: string) {
  return {
    version,
    name: `fixture-${version}`,
    checksum: createHash('sha256').update(sql).digest('hex'),
    sql
  }
}

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'P02 real PostgreSQL ordered migrations',
  () => {
    let database: Awaited<ReturnType<typeof createTestDatabase>>
    beforeAll(async () => {
      database = await createTestDatabase()
    })
    afterAll(async () => {
      await database?.close()
    })

    it('initializes an empty database once under simultaneous migrators and retains data during upgrade', async () => {
      await Promise.all([
        applyMigrations(database.pool, [database.migration]),
        applyMigrations(database.pool, [database.migration])
      ])
      expect(
        (await database.pool.query('SELECT version FROM public.project_assistant_migrations')).rows
      ).toEqual([{ version: 1 }])
      const second = migration(
        2,
        "CREATE TABLE project_assistant.upgrade_fixture (id integer PRIMARY KEY, value text NOT NULL); INSERT INTO project_assistant.upgrade_fixture VALUES (1, 'before-upgrade')"
      )
      await applyMigrations(database.pool, [database.migration, second])
      const third = migration(
        3,
        "ALTER TABLE project_assistant.upgrade_fixture ADD COLUMN extra text NOT NULL DEFAULT 'added'"
      )
      await applyMigrations(database.pool, [database.migration, second, third])
      expect(
        (await database.pool.query('SELECT * FROM project_assistant.upgrade_fixture')).rows
      ).toEqual([{ id: 1, value: 'before-upgrade', extra: 'added' }])
      const fourth = migration(
        4,
        'CREATE TABLE project_assistant.must_rollback (id integer); SELECT 1/0'
      )
      await expect(
        applyMigrations(database.pool, [database.migration, second, third, fourth])
      ).rejects.toMatchObject({ code: '22012' })
      expect(
        (
          await database.pool.query(
            "SELECT to_regclass('project_assistant.must_rollback') AS relation"
          )
        ).rows
      ).toEqual([{ relation: null }])
      expect(
        (
          await database.pool.query(
            'SELECT MAX(version) AS version FROM public.project_assistant_migrations'
          )
        ).rows
      ).toEqual([{ version: 3 }])
      await expect(applyMigrations(database.pool, [database.migration])).rejects.toThrow(
        'history mismatch'
      )
      await expect(
        applyMigrations(database.pool, [{ ...database.migration, checksum: 'bad' }, second, third])
      ).rejects.toThrow('Invalid')
      await expect(
        applyMigrations(database.pool, [
          { ...database.migration, name: 'edited-history' },
          second,
          third
        ])
      ).rejects.toThrow('history mismatch')
    })
  }
)
