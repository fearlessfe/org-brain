import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { ContextPatch, Identity } from '@orca-cloud/project-assistant-contract'
import {
  createContextDatabase,
  contextMigrations,
  contextIdentity,
  contextOk
} from './project-context-database.js'
import { applyMigrations } from '../src/postgres/apply-migrations.js'
import { createMemoryCoreClient } from '../src/project-memory/memory-core-client.js'
import { startMemoryCoreTestServer } from '../src/project-memory/memory-core-test-server.js'
import { createMemorySync } from '../src/project-memory/memory-sync.js'
import { createMemoryRecall } from '../src/project-memory/memory-recall.js'

export function memoryMigrations() {
  const result = contextMigrations()
  for (const [version, name, file] of [
    [4, 'project-notifications', '004-project-notifications.sql'],
    [5, 'project-memory', '005-project-memory.sql']
  ] as const) {
    if (result.some((migration) => migration.version === version)) continue
    const sql = readFileSync(new URL(`../src/postgres/sql/${file}`, import.meta.url), 'utf8')
    result.push({ version, name, sql, checksum: createHash('sha256').update(sql).digest('hex') })
  }
  return result.sort((a, b) => a.version - b.version)
}

export async function createMemoryDatabase() {
  const database = await createContextDatabase()
  try {
    await applyMigrations(database.pool, memoryMigrations())
    await database.grantRuntime()
    const server = await startMemoryCoreTestServer()
    const memory = createMemoryCoreClient({
      url: server.url,
      apiKey: 'fixture-key',
      serviceId: 'p07-test',
      recallMode: 'keyword'
    })
    const sync = createMemorySync({
      pool: database.applicationPool,
      memory,
      config: { retryDelayMs: 0, recheckDelayMs: 0 }
    })
    const recall = createMemoryRecall({ pool: database.applicationPool, memory })
    function update(
      projectId: string,
      expectedVersion: number,
      patch: ContextPatch = [
        { kind: 'add', category: 'constraint', text: 'Web only', source: { kind: 'manual' } }
      ],
      identity: Identity = contextIdentity
    ) {
      return database.contextDomain
        .patchContext({
          identity,
          input: { projectId, expectedVersion, requestId: randomUUID(), patch }
        })
        .then(contextOk)
    }
    return {
      ...database,
      server,
      memory,
      sync,
      recall,
      update,
      async close() {
        await server.close()
        await database.close()
      }
    }
  } catch (error) {
    await database.close()
    throw error
  }
}
