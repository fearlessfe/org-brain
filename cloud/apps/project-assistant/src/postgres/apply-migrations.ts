import { createHash } from 'node:crypto'
import type { Pool } from 'pg'
import { z } from 'zod'
import type { Migration } from './migrations.js'

const AppliedSchema = z.array(
  z.object({ version: z.number().int().positive(), name: z.string(), checksum: z.string() })
)

export async function applyMigrations(pool: Pool, migrations: readonly Migration[]): Promise<void> {
  for (const [index, migration] of migrations.entries()) {
    if (
      migration.version !== index + 1 ||
      createHash('sha256').update(migration.sql).digest('hex') !== migration.checksum
    ) {
      throw new Error('Invalid project assistant migration registry')
    }
  }
  const client = await pool.connect()
  let discard = false
  try {
    await client.query(
      "SELECT pg_advisory_lock(hashtextextended('project-assistant:migrations', 0))"
    )
    await client.query(`CREATE TABLE IF NOT EXISTS public.project_assistant_migrations (
      version integer PRIMARY KEY, name text NOT NULL, checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT clock_timestamp())`)
    const applied = AppliedSchema.parse(
      (
        await client.query<Record<string, unknown>>(
          'SELECT version, name, checksum FROM public.project_assistant_migrations ORDER BY version'
        )
      ).rows
    )
    for (const [index, previous] of applied.entries()) {
      const current = migrations[index]
      if (
        !current ||
        previous.version !== current.version ||
        previous.name !== current.name ||
        previous.checksum !== current.checksum
      ) {
        throw new Error('Project assistant migration history mismatch')
      }
    }
    for (const migration of migrations.slice(applied.length)) {
      await client.query('BEGIN')
      try {
        await client.query(migration.sql)
        await client.query(
          'INSERT INTO public.project_assistant_migrations(version, name, checksum) VALUES ($1, $2, $3)',
          [migration.version, migration.name, migration.checksum]
        )
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {
          discard = true
        })
        throw error
      }
    }
  } finally {
    await client
      .query("SELECT pg_advisory_unlock(hashtextextended('project-assistant:migrations', 0))")
      .catch(() => {
        discard = true
      })
    client.release(discard)
  }
}
