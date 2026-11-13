import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import {
  createContextDatabase,
  contextIdentity as identity,
  contextOk as ok
} from '../../test-support/project-context-database.js'
import { applyMigrations } from '../postgres/apply-migrations.js'
import { migrations } from '../postgres/migrations.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { prepareMemorySources } from './memory-source-state.js'
import { createMemorySync } from './memory-sync.js'
import { createMemoryCoreClient } from './memory-core-client.js'
import { startMemoryCoreTestServer } from './memory-core-test-server.js'

it.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'upgrades v8 bindings without rewriting confirmed context or source identities',
  async () => {
    const db = await createContextDatabase(migrations.filter((migration) => migration.version <= 8))
    const server = await startMemoryCoreTestServer()
    try {
      const project = await db.project()
      const context = ok(
        await db.contextDomain.patchContext({
          identity,
          input: {
            projectId: project.id,
            expectedVersion: 0,
            requestId: randomUUID(),
            patch: [
              {
                kind: 'add',
                category: 'constraint',
                text: 'Preserve the existing decision',
                source: { kind: 'manual' }
              }
            ]
          }
        })
      )
      await domainTransaction(db.applicationPool, (client) =>
        prepareMemorySources({ client, identity, projectId: project.id })
      )
      const before = await db.pool.query(
        'SELECT id,record,outbox_id FROM project_assistant.memory_bindings WHERE project_id=$1',
        [project.id]
      )
      await applyMigrations(db.pool, migrations)
      await db.grantRuntime()
      const memory = createMemoryCoreClient({
        url: server.url,
        apiKey: 'fixture-key',
        serviceId: 'upgrade',
        recallMode: 'keyword'
      })
      const sync = createMemorySync({
        pool: db.applicationPool,
        memory,
        fitsWrite: memory.fitsWrite
      })
      expect(
        ok(
          await sync.syncProject({
            identity,
            projectId: project.id,
            signal: new AbortController().signal
          })
        )
      ).toMatchObject({ status: { kind: 'synced' } })
      const after = await db.pool.query(
        'SELECT id,record,outbox_id FROM project_assistant.memory_bindings WHERE project_id=$1',
        [project.id]
      )
      expect(after.rows).toEqual(before.rows)
      expect(
        ok(await db.contextDomain.getContext({ identity, input: { projectId: project.id } }))
      ).toEqual(context)
    } finally {
      await server.close()
      await db.close()
    }
  }
)
