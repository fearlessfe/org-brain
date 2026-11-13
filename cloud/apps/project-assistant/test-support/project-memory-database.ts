import { randomUUID } from 'node:crypto'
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
  return contextMigrations()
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
      fitsWrite: memory.fitsWrite,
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
