import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { Pool } from 'pg'
import { applyMigrations } from '../src/postgres/apply-migrations.js'

export async function createTestDatabase() {
  const source = process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL
  if (!source) throw new Error('not-executed: PROJECT_ASSISTANT_TEST_DATABASE_URL is required')
  const url = new URL(source)
  if (!url.pathname.startsWith('/project_assistant_p02_'))
    throw new Error('P02 requires an isolated test database')
  const suffix = randomUUID().replaceAll('-', '')
  const name = `project_assistant_p02_${suffix}`
  const role = `p02_runtime_${suffix}`
  const password = randomUUID().replaceAll('-', '')
  const sql = await readFile(
    new URL('../src/postgres/drafts/p02-projects.sql', import.meta.url),
    'utf8'
  )
  const admin = new Pool({ connectionString: source, max: 1 })
  try {
    await admin.query(`CREATE ROLE "${role}" LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${password}'`)
    await admin.query(`CREATE DATABASE "${name}"`)
  } catch (error) {
    await admin.query(`DROP ROLE IF EXISTS "${role}"`).catch(() => {})
    await admin.end()
    throw error
  }
  url.pathname = `/${name}`
  const pool = new Pool({ connectionString: url.toString(), max: 12 })
  const runtimeUrl = new URL(url)
  runtimeUrl.username = role
  runtimeUrl.password = password
  const applicationPool = new Pool({ connectionString: runtimeUrl.toString(), max: 12 })
  const migration = {
    version: 1,
    name: 'project-domain',
    checksum: createHash('sha256').update(sql).digest('hex'),
    sql
  }
  return {
    pool,
    applicationPool,
    migration,
    async migrate() {
      await applyMigrations(pool, [migration])
      await pool.query(`GRANT USAGE ON SCHEMA project_assistant TO "${role}"`)
      await pool.query(
        `GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA project_assistant TO "${role}"`
      )
      await pool.query(`GRANT USAGE ON ALL SEQUENCES IN SCHEMA project_assistant TO "${role}"`)
    },
    async close() {
      await applicationPool.end()
      await pool.end()
      try {
        await admin.query(`DROP DATABASE "${name}"`)
      } finally {
        try {
          await admin.query(`DROP ROLE "${role}"`)
        } finally {
          await admin.end()
        }
      }
    }
  }
}
