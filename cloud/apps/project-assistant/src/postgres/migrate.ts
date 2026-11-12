import { Pool } from 'pg'
import { loadMigrationConfig } from '../config.js'
import { applyMigrations } from './apply-migrations.js'
import { migrations } from './migrations.js'

try {
  const config = loadMigrationConfig()
  const pool = new Pool({
    connectionString: config.databaseUrl,
    max: 1,
    connectionTimeoutMillis: 5000
  })
  pool.on('error', () => {
    process.stderr.write('{"event":"project_assistant_migration_connection_failed"}\n')
    process.exitCode = 1
  })
  try {
    await applyMigrations(pool, migrations)
    process.stdout.write(
      JSON.stringify({
        event: 'project_assistant_migrations_applied',
        version: migrations.at(-1)?.version ?? 0
      }) + '\n'
    )
  } finally {
    await pool.end()
  }
} catch {
  process.stderr.write('{"event":"project_assistant_migration_failed"}\n')
  process.exitCode = 1
}
