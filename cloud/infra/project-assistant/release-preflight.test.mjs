import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, readFile, rm, chmod, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { prepareRelease, runCli } from './release-preflight.mjs'

const digest = (value) => createHash('sha256').update(value).digest('hex')
const now = Date.now() + 2000
const migrations = [1, 2].map((version) => ({
  version,
  name: `version-${version}`,
  sql: `SELECT ${version};`,
  checksum: digest(`SELECT ${version};`)
}))

async function writeArtifact(root, registry) {
  await mkdir(join(root, 'dist/postgres'), { recursive: true })
  await writeFile(join(root, 'package.json'), '{"type":"module"}')
  // Executable entry points must never be imported by preflight.
  for (const name of ['index.js', 'postgres/migrate.js'])
    await writeFile(join(root, 'dist', name), 'throw new Error("entry point executed")')
  await writeFile(
    join(root, 'dist/config.js'),
    `
    export const loadConfig = (env) => JSON.parse(env.TEST_CONFIG);
    export const loadMigrationConfig = (env) => ({ databaseUrl: env.PROJECT_ASSISTANT_MIGRATION_DATABASE_URL });
  `
  )
  await writeFile(
    join(root, 'dist/postgres/migrations.js'),
    `export const migrations = ${JSON.stringify(registry)}`
  )
}

async function fixture(t, previousRegistry = migrations) {
  const root = await mkdtemp(join(tmpdir(), 'assistant-preflight-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const options = Object.fromEntries(
    ['candidate', 'previous', 'runtimeEnv', 'migrationEnv', 'backup', 'restoreEvidence'].map(
      (key) => [key, join(root, key)]
    )
  )
  await writeArtifact(options.candidate, migrations)
  await writeArtifact(options.previous, previousRegistry)
  const config = {
    host: '127.0.0.1',
    backend: {
      kind: 'enabled',
      databaseUrl: 'postgresql://runtime:PRIVATE_PASSWORD@127.0.0.1:5432/postgres',
      model: { kind: 'enabled' },
      officialMemory: { coreUrl: 'http://official-memory-core:8420' },
      realtime: { kind: 'enabled' },
      limits: { inputTokens: 24000, contextTokens: 12000, outputTokens: 8000, leaseMs: 30000 }
    }
  }
  const saveConfig = () =>
    writeFile(options.runtimeEnv, `TEST_CONFIG='${JSON.stringify(config)}'\n`, { mode: 0o600 })
  await saveConfig()
  await writeFile(
    options.migrationEnv,
    'PROJECT_ASSISTANT_MIGRATION_DATABASE_URL=postgresql://migration:PRIVATE_PASSWORD@127.0.0.1:5432/postgres\n',
    { mode: 0o600 }
  )
  await writeFile(options.backup, 'test backup', { mode: 0o600 })
  await utimes(options.backup, new Date(now - 1000), new Date(now - 1000))
  const evidence = {
    backupSha256: digest('test backup'),
    restoredAt: new Date(now).toISOString(),
    schemaVersion: previousRegistry.at(-1)?.version ?? 0,
    result: 'passed',
    projectRead: true,
    contextRead: true,
    planRead: true
  }
  const saveEvidence = () =>
    writeFile(options.restoreEvidence, JSON.stringify(evidence), { mode: 0o600 })
  await saveEvidence()
  return { options, config, saveConfig, evidence, saveEvidence }
}

test('prepares same-schema release without running service or migration, exposing only safe metadata', async (t) => {
  const { options } = await fixture(t)
  const result = await prepareRelease(options, now)
  assert.equal(result.rollback, 'previous-binary-after-runtime-verification')
  assert.equal(result.externalServicesVerified, false)
  assert.equal(result.deploymentExecuted, false)
  assert.equal(result.candidateSchemaVersion, 2)
  assert.equal(JSON.stringify(result).includes('PRIVATE_PASSWORD'), false)
  assert.equal(JSON.stringify(result).includes(options.candidate), false)
})

test('schema upgrade requires backup restore before running old binary', async (t) => {
  const { options } = await fixture(t, migrations.slice(0, 1))
  const result = await prepareRelease(options, now)
  assert.equal(result.rollback, 'restore-backup-before-previous-binary')
  assert.equal(result.previousSchemaVersion, 1)
})

test('rejects changed migration history even when checksum matches SQL', async (t) => {
  const { options } = await fixture(t, [{ ...migrations[0], name: 'changed' }])
  await assert.rejects(prepareRelease(options, now), /migration-history-changed/)
})

test('rejects SQL with mismatched checksum and missing compiled entry', async (t) => {
  const { options } = await fixture(t)
  await writeArtifact(options.candidate, [{ ...migrations[0], sql: 'CHANGED' }])
  await assert.rejects(prepareRelease(options, now), /migration-registry-invalid/)
  await rm(join(options.candidate, 'dist/index.js'))
  await assert.rejects(prepareRelease(options, now))
})

test('rejects disabled business components and a public development listener', async (t) => {
  for (const field of ['model', 'realtime']) {
    const { options, config, saveConfig } = await fixture(t)
    config.backend[field].kind = 'disabled'
    await saveConfig()
    await assert.rejects(prepareRelease(options, now), new RegExp(`${field}-disabled`))
  }
  const disabledMemory = await fixture(t)
  delete disabledMemory.config.backend.officialMemory
  await disabledMemory.saveConfig()
  await assert.rejects(prepareRelease(disabledMemory.options, now), /memory-disabled/)
  const { options, config, saveConfig } = await fixture(t)
  config.host = '0.0.0.0'
  await saveConfig()
  await assert.rejects(prepareRelease(options, now), /not-loopback/)
})

test('rejects role reuse, different database targets and mixed credential files', async (t) => {
  const { options } = await fixture(t)
  await writeFile(
    options.migrationEnv,
    'PROJECT_ASSISTANT_MIGRATION_DATABASE_URL=postgresql://runtime:p@127.0.0.1:5432/postgres'
  )
  await assert.rejects(prepareRelease(options, now), /roles-not-separated/)
  await writeFile(
    options.migrationEnv,
    'PROJECT_ASSISTANT_MIGRATION_DATABASE_URL=postgresql://migration:p@another-host:5432/postgres'
  )
  await assert.rejects(prepareRelease(options, now), /target-mismatch/)
  await writeFile(options.migrationEnv, 'UNRELATED_SECRET=secret')
  await assert.rejects(prepareRelease(options, now), /not-isolated/)
  await writeFile(
    options.runtimeEnv,
    (await readFile(options.runtimeEnv, 'utf8')) +
      'PROJECT_ASSISTANT_MIGRATION_DATABASE_URL=secret\n'
  )
  await assert.rejects(prepareRelease(options, now), /runtime-contains-migration/)
})

test('rejects stale backup and restore evidence for different bytes or missing business reads', async (t) => {
  const { options, evidence, saveEvidence } = await fixture(t)
  await utimes(options.backup, new Date(now - 90_000_000), new Date(now - 90_000_000))
  await assert.rejects(prepareRelease(options, now), /backup-invalid/)
  await utimes(options.backup, new Date(now - 1000), new Date(now - 1000))
  for (const patch of [
    { backupSha256: 'wrong' },
    { planRead: false },
    { schemaVersion: 99 },
    { restoredAt: 'bad' }
  ]) {
    const original = { ...evidence }
    Object.assign(evidence, patch)
    await saveEvidence()
    await assert.rejects(prepareRelease(options, now), /restore-evidence-invalid/)
    Object.assign(evidence, original)
  }
})

test(
  'rejects world-readable secrets on systems with Unix permission bits',
  { skip: process.platform === 'win32' },
  async (t) => {
    const { options } = await fixture(t)
    await chmod(options.runtimeEnv, 0o644)
    await assert.rejects(prepareRelease(options, now), /private-file-permissions/)
  }
)

test('CLI exits nonzero without printing raw errors, credential values or file paths', async (t) => {
  const output = []
  t.mock.method(process.stderr, 'write', (value) => {
    output.push(value)
    return true
  })
  const code = await runCli(['--candidate', '/private/PRIVATE_PASSWORD'])
  assert.equal(code, 1)
  assert.deepEqual(output, ['{"event":"project_assistant_release_preflight_failed"}\n'])
})

test('first release has an explicit empty-schema backup and no previous binary', async (t) => {
  const { options, evidence, saveEvidence } = await fixture(t)
  options.initialRelease = true
  delete options.previous
  evidence.schemaVersion = 0
  evidence.businessSchemaAbsent = true
  await saveEvidence()
  const result = await prepareRelease(options, now)
  assert.equal(result.previousSchemaVersion, 0)
  assert.equal(result.rollback, 'restore-backup-and-remove-candidate')
  options.previous = options.candidate
  await assert.rejects(prepareRelease(options, now), /previous-release-required/)
})

test('encoded usernames cannot disguise identical database roles', async (t) => {
  const { options } = await fixture(t)
  await writeFile(
    options.migrationEnv,
    'PROJECT_ASSISTANT_MIGRATION_DATABASE_URL=postgresql://%72untime:p@127.0.0.1:5432/postgres'
  )
  await assert.rejects(prepareRelease(options, now), /roles-not-separated/)
})

test('CLI success prints a reviewable report for complete flags', async (t) => {
  const { options } = await fixture(t)
  const output = []
  t.mock.method(Date, 'now', () => now)
  t.mock.method(process.stdout, 'write', (value) => {
    output.push(value)
    return true
  })
  const code = await runCli([
    '--candidate',
    options.candidate,
    '--previous',
    options.previous,
    '--runtime-env',
    options.runtimeEnv,
    '--migration-env',
    options.migrationEnv,
    '--backup',
    options.backup,
    '--restore-evidence',
    options.restoreEvidence
  ])
  assert.equal(code, 0)
  assert.equal(output.length, 1)
  assert.equal(JSON.parse(output[0]).event, 'project_assistant_release_prepared')
})

test('non-contiguous registry and schema downgrade are rejected', async (t) => {
  const { options } = await fixture(t)
  await writeArtifact(options.candidate, [migrations[1]])
  await assert.rejects(prepareRelease(options, now), /migration-registry-invalid/)
  const next = await fixture(t)
  await writeArtifact(next.options.candidate, migrations.slice(0, 1))
  await assert.rejects(prepareRelease(next.options, now), /migration-history-changed/)
})

test('tracks newly added runtime tables/views and verifies live runtime grants when requested', async (t) => {
  const v1Sql = 'CREATE TABLE project_assistant.projects (id uuid PRIMARY KEY);'
  const v2Sql = `
    CREATE TABLE project_assistant.plan_work (plan_id uuid PRIMARY KEY);
    CREATE VIEW project_assistant.visible_room_members AS SELECT id FROM project_assistant.projects;
  `
  const prevRegistry = [{ version: 1, name: 'v1', sql: v1Sql, checksum: digest(v1Sql) }]
  const nextRegistry = [
    ...prevRegistry,
    { version: 2, name: 'v2', sql: v2Sql, checksum: digest(v2Sql) }
  ]
  const { options } = await fixture(t, prevRegistry)
  await writeArtifact(options.candidate, nextRegistry)

  const offline = await prepareRelease(options, now)
  assert.deepEqual(offline.runtimeGrants, {
    verified: false,
    requiredTables: ['projects', 'plan_work'],
    requiredViews: ['visible_room_members'],
    addedTables: ['plan_work'],
    addedViews: ['visible_room_members']
  })

  await writeFile(
    join(options.candidate, 'dist/postgres/runtime-database.js'),
    'export async function openRuntimeDatabase() { throw new Error("Runtime relation privileges mismatch") }'
  )
  await assert.rejects(
    prepareRelease({ ...options, verifyRuntimeGrants: true }, now),
    /runtime-grants-invalid/
  )

  let verifiedUrl = null
  let closed = false
  await writeFile(
    join(options.candidate, 'dist/postgres/runtime-database.js'),
    'export async function openRuntimeDatabase() { return { async end() {} } }'
  )
  const verified = await prepareRelease(
    {
      ...options,
      verifyRuntimeGrants: true,
      verifyRuntimeDatabase: async (url) => {
        verifiedUrl = url
        closed = true
      }
    },
    now
  )
  assert.equal(verifiedUrl, 'postgresql://runtime:PRIVATE_PASSWORD@127.0.0.1:5432/postgres')
  assert.equal(closed, true)
  assert.equal(verified.scope, 'runtime-grants-verified-preflight')
  assert.equal(verified.runtimeGrants.verified, true)
})
