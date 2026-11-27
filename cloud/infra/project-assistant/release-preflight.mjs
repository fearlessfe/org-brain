import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { parseArgs, parseEnv } from 'node:util'
import { pathToFileURL } from 'node:url'

const digest = (value) => createHash('sha256').update(value).digest('hex')
const reject = (reason) => {
  throw new Error(reason)
}

async function readPrivateFile(path) {
  const info = await stat(path)
  if (!info.isFile() || (process.platform !== 'win32' && info.mode & 0o077))
    reject('private-file-permissions')
  return readFile(path, 'utf8')
}

function extractSchemaRelations(entries) {
  const tables = new Set()
  const views = new Set()
  const pattern =
    /\b(CREATE|DROP)\s+(?:OR\s+REPLACE\s+)?(TABLE|VIEW)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?project_assistant\.([a-z_][a-z0-9_]*)\b/gi
  for (const entry of entries) {
    const cleaned = entry.sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ')
    for (const match of cleaned.matchAll(pattern)) {
      const target = match[2].toUpperCase() === 'TABLE' ? tables : views
      if (match[1].toUpperCase() === 'CREATE') target.add(match[3].toLowerCase())
      else target.delete(match[3].toLowerCase())
    }
  }
  return { tables: [...tables], views: [...views] }
}

async function loadArtifact(root) {
  await Promise.all(
    ['index.js', 'postgres/migrate.js'].map(async (name) => {
      if (!(await stat(join(root, 'dist', name))).isFile()) reject('artifact-incomplete')
    })
  )
  const config = await import(pathToFileURL(join(root, 'dist/config.js')).href)
  const { migrations } = await import(pathToFileURL(join(root, 'dist/postgres/migrations.js')).href)
  if (!Array.isArray(migrations) || migrations.length === 0) reject('migration-registry-invalid')
  const registry = migrations.map((migration, index) => {
    if (
      migration.version !== index + 1 ||
      typeof migration.name !== 'string' ||
      typeof migration.sql !== 'string' ||
      !/^[a-f0-9]{64}$/.test(migration.checksum) ||
      digest(migration.sql) !== migration.checksum
    )
      reject('migration-registry-invalid')
    return { version: migration.version, name: migration.name, checksum: migration.checksum }
  })
  return { config, registry, relations: extractSchemaRelations(migrations) }
}

async function verifyCandidateRuntimeGrants(root, databaseUrl) {
  try {
    const { openRuntimeDatabase } = await import(
      pathToFileURL(join(root, 'dist/postgres/runtime-database.js')).href
    )
    const pool = await openRuntimeDatabase(databaseUrl)
    await pool.end()
  } catch {
    reject('runtime-grants-invalid')
  }
}

function sameMigration(left, right) {
  return (
    left?.version === right?.version &&
    left?.name === right?.name &&
    left?.checksum === right?.checksum
  )
}

function checkDatabaseRoles(runtimeUrl, migrationUrl) {
  const runtime = new URL(runtimeUrl)
  const migration = new URL(migrationUrl)
  if (
    runtime.hostname !== migration.hostname ||
    runtime.port !== migration.port ||
    runtime.pathname !== migration.pathname ||
    runtime.search !== migration.search
  )
    reject('database-target-mismatch')
  if (decodeURIComponent(runtime.username) === decodeURIComponent(migration.username))
    reject('database-roles-not-separated')
}

async function verifyBackup(backupPath, evidencePath, previousVersion, now) {
  const info = await stat(backupPath)
  if (
    !info.isFile() ||
    info.size === 0 ||
    now - info.mtimeMs > 86_400_000 ||
    info.mtimeMs > now ||
    (process.platform !== 'win32' && info.mode & 0o077)
  )
    reject('backup-invalid')
  const hash = createHash('sha256')
  // Hash incrementally so a production dump does not enter memory all at once.
  const { createReadStream } = await import('node:fs')
  for await (const chunk of createReadStream(backupPath)) hash.update(chunk)
  const backupSha256 = hash.digest('hex')
  const evidence = JSON.parse(await readPrivateFile(evidencePath))
  const restoredAt = Date.parse(evidence.restoredAt)
  if (
    evidence.backupSha256 !== backupSha256 ||
    evidence.schemaVersion !== previousVersion ||
    evidence.result !== 'passed' ||
    !Number.isFinite(restoredAt) ||
    restoredAt > now ||
    now - restoredAt > 86_400_000 ||
    restoredAt < info.mtimeMs ||
    (previousVersion === 0
      ? evidence.businessSchemaAbsent !== true
      : evidence.projectRead !== true ||
        evidence.contextRead !== true ||
        evidence.planRead !== true)
  )
    reject('restore-evidence-invalid')
  return backupSha256
}

export async function prepareRelease(options, now = Date.now()) {
  const candidateRoot = resolve(options.candidate)
  const candidate = await loadArtifact(candidateRoot)
  if (Boolean(options.previous) === Boolean(options.initialRelease))
    reject('previous-release-required')
  const previous = options.initialRelease
    ? { registry: [], relations: { tables: [], views: [] } }
    : await loadArtifact(resolve(options.previous))
  if (
    previous.registry.length > candidate.registry.length ||
    previous.registry.some(
      (migration, index) => !sameMigration(migration, candidate.registry[index])
    )
  )
    reject('migration-history-changed')
  const runtimeEnv = parseEnv(await readPrivateFile(options.runtimeEnv))
  const migrationEnv = parseEnv(await readPrivateFile(options.migrationEnv))
  if ('PROJECT_ASSISTANT_MIGRATION_DATABASE_URL' in runtimeEnv)
    reject('runtime-contains-migration-credential')
  if (Object.keys(migrationEnv).some((key) => key !== 'PROJECT_ASSISTANT_MIGRATION_DATABASE_URL'))
    reject('migration-env-not-isolated')
  const config = candidate.config.loadConfig(runtimeEnv)
  const migration = candidate.config.loadMigrationConfig(migrationEnv)
  if (!['127.0.0.1', '::1'].includes(config.host)) reject('development-listener-not-loopback')
  if (config.backend.kind !== 'enabled') reject('business-backend-disabled')
  if (config.backend.model.kind !== 'enabled') reject('model-disabled')
  if (!config.backend.officialMemory) reject('memory-disabled')
  if (config.backend.realtime.kind !== 'enabled') reject('realtime-disabled')
  checkDatabaseRoles(config.backend.databaseUrl, migration.databaseUrl)
  const backupSha256 = await verifyBackup(
    options.backup,
    options.restoreEvidence,
    previous.registry.at(-1)?.version ?? 0,
    now
  )
  if (options.verifyRuntimeGrants) {
    const verify =
      options.verifyRuntimeDatabase ??
      ((databaseUrl) => verifyCandidateRuntimeGrants(candidateRoot, databaseUrl))
    try {
      await verify(config.backend.databaseUrl)
    } catch {
      reject('runtime-grants-invalid')
    }
  }
  const previousTables = new Set(previous.relations.tables)
  const previousViews = new Set(previous.relations.views)
  return {
    event: 'project_assistant_release_prepared',
    scope: options.verifyRuntimeGrants
      ? 'runtime-grants-verified-preflight'
      : 'offline-development-preflight',
    previousSchemaVersion: previous.registry.at(-1)?.version ?? 0,
    candidateSchemaVersion: candidate.registry.at(-1).version,
    rollback: options.initialRelease
      ? 'restore-backup-and-remove-candidate'
      : previous.registry.length === candidate.registry.length
        ? 'previous-binary-after-runtime-verification'
        : 'restore-backup-before-previous-binary',
    backupSha256,
    migrations: candidate.registry,
    runtimeGrants: {
      verified: Boolean(options.verifyRuntimeGrants),
      requiredTables: candidate.relations.tables,
      requiredViews: candidate.relations.views,
      addedTables: candidate.relations.tables.filter((name) => !previousTables.has(name)),
      addedViews: candidate.relations.views.filter((name) => !previousViews.has(name))
    },
    limits: config.backend.limits,
    deploymentExecuted: false,
    externalServicesVerified: false
  }
}

export async function runCli(args = process.argv.slice(2)) {
  try {
    const { values } = parseArgs({
      args,
      options: Object.fromEntries(
        ['candidate', 'previous', 'runtime-env', 'migration-env', 'backup', 'restore-evidence']
          .map((name) => [name, { type: 'string' }])
          .concat([
            ['initial-release', { type: 'boolean' }],
            ['verify-runtime-grants', { type: 'boolean' }]
          ])
      )
    })
    if (
      ['candidate', 'runtime-env', 'migration-env', 'backup', 'restore-evidence'].some(
        (name) => !values[name]
      )
    )
      reject('arguments-required')
    const report = await prepareRelease({
      candidate: values.candidate,
      previous: values.previous,
      initialRelease: values['initial-release'],
      verifyRuntimeGrants: values['verify-runtime-grants'],
      runtimeEnv: values['runtime-env'],
      migrationEnv: values['migration-env'],
      backup: values.backup,
      restoreEvidence: values['restore-evidence']
    })
    process.stdout.write(JSON.stringify(report) + '\n')
    return 0
  } catch {
    // Imported validators and file errors can contain credentials or private paths.
    process.stderr.write('{"event":"project_assistant_release_preflight_failed"}\n')
    return 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  process.exitCode = await runCli()
