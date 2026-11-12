import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { applyMigrations } from '../src/postgres/apply-migrations.js'
import { migrations } from '../src/postgres/migrations.js'

export async function createTestDatabase() {
  const source = process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL
  if (!source) throw new Error('not-executed: PROJECT_ASSISTANT_TEST_DATABASE_URL is required')
  const url = new URL(source)
  if (!url.pathname.startsWith('/project_assistant_p02_'))
    throw new Error('P02 requires an isolated test database')
  const suffix = randomUUID().replaceAll('-', '')
  const name = `project_assistant_p02_${suffix}`
  const role = `p02_runtime_${suffix}`
  const migrationRole = `p02_migration_${suffix}`
  const password = randomUUID().replaceAll('-', '')
  const migrationPassword = randomUUID().replaceAll('-', '')
  const admin = new Pool({ connectionString: source, max: 1 })
  try {
    await admin.query(`CREATE ROLE "${role}" LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${password}'`)
    await admin.query(
      `CREATE ROLE "${migrationRole}" LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${migrationPassword}'`
    )
    await admin.query(`CREATE DATABASE "${name}" OWNER "${migrationRole}"`)
  } catch (error) {
    await admin.query(`DROP ROLE IF EXISTS "${role}"`).catch(() => {})
    await admin.query(`DROP ROLE IF EXISTS "${migrationRole}"`).catch(() => {})
    await admin.end()
    throw error
  }
  url.pathname = `/${name}`
  url.username = migrationRole
  url.password = migrationPassword
  const pool = new Pool({ connectionString: url.toString(), max: 12 })
  const runtimeUrl = new URL(url)
  runtimeUrl.username = role
  runtimeUrl.password = password
  const applicationPool = new Pool({ connectionString: runtimeUrl.toString(), max: 12 })
  const migration = migrations[0]
  if (!migration) throw new Error('Missing project assistant migration')
  async function grantRuntime() {
    await pool.query(`GRANT SELECT ON public.project_assistant_migrations TO "${role}"`)
    await pool.query(`GRANT USAGE ON SCHEMA project_assistant TO "${role}"`)
    await pool.query(
      `GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA project_assistant TO "${role}"`
    )
    await pool.query(`GRANT USAGE ON ALL SEQUENCES IN SCHEMA project_assistant TO "${role}"`)
  }
  return {
    pool,
    applicationPool,
    migration,
    migrationUrl: url.toString(),
    runtimeUrl: runtimeUrl.toString(),
    async migrate() {
      await applyMigrations(pool, migrations)
      await grantRuntime()
    },
    grantRuntime,
    async close() {
      await applicationPool.end()
      await pool.end()
      try {
        await admin.query(`DROP DATABASE "${name}"`)
      } finally {
        try {
          await admin.query(`DROP ROLE "${role}"`)
          await admin.query(`DROP ROLE "${migrationRole}"`)
        } finally {
          await admin.end()
        }
      }
    }
  }
}
