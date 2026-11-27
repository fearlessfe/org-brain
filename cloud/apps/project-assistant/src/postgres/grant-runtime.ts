import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Pool } from 'pg'
import { z } from 'zod'
import { loadMigrationConfig } from '../config.js'
import { migrations } from './migrations.js'

const grantRuntimeSql = readFileSync(new URL('./grant-runtime.sql', import.meta.url), 'utf8')
const RuntimeRoleNameSchema = z.string().trim().min(1).max(63)

export function loadRuntimeGrantConfig(env: NodeJS.ProcessEnv = process.env) {
  const migration = loadMigrationConfig(env)
  const parsed = RuntimeRoleNameSchema.safeParse(env.PROJECT_ASSISTANT_RUNTIME_ROLE)
  if (!parsed.success) {
    throw new Error('Invalid project assistant configuration: PROJECT_ASSISTANT_RUNTIME_ROLE')
  }
  return { databaseUrl: migration.databaseUrl, runtimeRole: parsed.data }
}

export async function grantRuntimeRole(pool: Pool, runtimeRole: string): Promise<void> {
  const role = RuntimeRoleNameSchema.parse(runtimeRole)
  const client = await pool.connect()
  let discard = false
  try {
    await client.query('BEGIN')
    await client.query("SELECT set_config('project_assistant.runtime_role', $1, true)", [role])
    await client.query(grantRuntimeSql)
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {
      discard = true
    })
    throw error
  } finally {
    client.release(discard)
  }
}

export async function runGrantRuntimeCli(env: NodeJS.ProcessEnv = process.env): Promise<number> {
  try {
    const config = loadRuntimeGrantConfig(env)
    const pool = new Pool({
      connectionString: config.databaseUrl,
      max: 1,
      connectionTimeoutMillis: 5000
    })
    pool.on('error', () => {
      process.stderr.write('{"event":"project_assistant_runtime_grant_connection_failed"}\n')
      process.exitCode = 1
    })
    try {
      await grantRuntimeRole(pool, config.runtimeRole)
      process.stdout.write(
        JSON.stringify({
          event: 'project_assistant_runtime_granted',
          version: migrations.at(-1)?.version ?? 0
        }) + '\n'
      )
      return 0
    } finally {
      await pool.end()
    }
  } catch {
    process.stderr.write('{"event":"project_assistant_runtime_grant_failed"}\n')
    return 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await runGrantRuntimeCli()
}
