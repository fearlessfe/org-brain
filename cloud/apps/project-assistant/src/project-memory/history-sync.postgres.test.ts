import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkpointDatabase } from '../../test-support/checkpoint-database.js'
import {
  contextIdentity as identity,
  otherContextIdentity as other,
  contextOk as ok
} from '../../test-support/project-context-database.js'
import { startMemoryCoreTestServer } from './memory-core-test-server.js'
import { createMemoryCoreClient } from './memory-core-client.js'
import { createHistorySync } from './history-sync.js'
import { createMemorySync } from './memory-sync.js'
import { createMemoryRecall, verifyMemoryRecords } from './memory-recall.js'
import { domainTransaction } from '../postgres/domain-transaction.js'

const signal = new AbortController().signal

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'isolated discussion history projection',
  () => {
    let db: Awaited<ReturnType<typeof checkpointDatabase>>
    let server: Awaited<ReturnType<typeof startMemoryCoreTestServer>>
    beforeEach(async () => {
      db = await checkpointDatabase()
      server = await startMemoryCoreTestServer({ semanticProtocol: true, historyProtocol: true })
    })
    afterEach(async () => {
      await Promise.all([db?.close(), server?.close()])
    })
    const memory = () =>
      createMemoryCoreClient(
        {
          url: server.url,
          apiKey: 'fixture-key',
          serviceId: 'history-proof',
          recallMode: 'semantic',
          semanticProtocol: 'orca-semantic-v1',
          historyProtocol: 'orca-history-v1'
        },
        'history'
      )
    const sync = (port = memory()) =>
      createHistorySync({ pool: db.applicationPool, memory: port, issuer: identity.issuer })
    const recall = (text = 'React') =>
      createMemoryRecall({ pool: db.applicationPool, memory: memory(), projection: 'history' })
        .query({ identity, projectId: db.first.project.id, text, limit: 20, signal })
        .then(ok)
    async function original() {
      const turn = await db.send('We chose React because of the existing components')
      await db.finish(turn, 'React was a suggestion, not an accepted decision')
      await sync().runOnce(signal)
      return turn
    }

    it('keeps old discussion after a formal background update, with its original version and current permissions', async () => {
      await original()
      ok(
        await db.contextDomain.patchContext({
          identity,
          input: {
            projectId: db.first.project.id,
            requestId: crypto.randomUUID(),
            expectedVersion: 0,
            patch: [
              { kind: 'add', category: 'decision', text: 'Use Vue now', source: { kind: 'manual' } }
            ]
          }
        })
      )
      const result = await recall()
      expect(result.kind).toBe('available')
      if (result.kind !== 'available') throw new Error('Missing recall')
      expect(result.records).toHaveLength(2)
      expect(
        result.records.every((record) =>
          record.sources.every((source) => source.contextVersion === 0)
        )
      ).toBe(true)
      expect(
        await domainTransaction(db.applicationPool, (client) =>
          verifyMemoryRecords({
            client,
            identity,
            projectId: db.first.project.id,
            version: 1,
            records: result.records
          })
        )
      ).toBe(true)
      expect(server.rows).toHaveLength(0)
      expect(server.historyRows).toHaveLength(2)
      expect(server.calls.every((call) => call.path.startsWith('/v3/internal/orca-history/'))).toBe(
        true
      )
      expect(
        await createMemoryRecall({
          pool: db.applicationPool,
          memory: memory(),
          projection: 'history'
        }).query({
          identity: other,
          projectId: db.first.project.id,
          text: 'React',
          limit: 20,
          signal
        })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      await db.pool.query(
        "UPDATE project_assistant.project_members SET status='revoked' WHERE project_id=$1",
        [db.first.project.id]
      )
      await expect(recall()).rejects.toThrow('not-found')
    })

    it('backfills in durable pages and reuses recorded chunks after worker restart', async () => {
      for (let i = 0; i < 23; i++) await db.finish(await db.send(`Historical message ${i}`))
      const first = sync()
      await first.runOnce(signal)
      const cursor1 = (
        await db.pool.query('SELECT cursor FROM project_assistant.discussion_history_projection')
      ).rows[0]?.cursor
      expect(Number(cursor1)).toBe(10)
      await sync().runOnce(signal)
      for (let i = 0; i < 12; i++) await sync().runOnce(signal)
      expect(
        (await db.pool.query('SELECT count(*) FROM project_assistant.memory_history_bindings'))
          .rows[0]?.count
      ).toBe('46')
      expect(server.historyRows).toHaveLength(46)
      await sync().runOnce(signal)
      expect(server.historyRows).toHaveLength(46)
    })

    it('blocks a withdrawn source immediately and keeps uncertain remote deletion retryable', async () => {
      const turn = await original()
      await db.pool.query(
        'INSERT INTO project_assistant.withdrawn_messages(message_id) VALUES($1)',
        [turn.message.id]
      )
      expect(await recall()).toMatchObject({ records: [] })
      const real = memory()
      const uncertain = {
        ...real,
        delete: async () => ({ kind: 'unverifiable' as const, reason: 'unavailable' as const })
      }
      await sync(uncertain).runOnce(signal)
      expect(server.historyRows).toHaveLength(2)
      expect(
        (
          await db.pool.query(
            "SELECT 1 FROM project_assistant.memory_history_bindings WHERE state='retired'"
          )
        ).rows
      ).toHaveLength(0)
      await db.pool.query(
        'UPDATE project_assistant.memory_history_bindings SET next_attempt_at=clock_timestamp()'
      )
      await sync().runOnce(signal)
      expect(server.historyRows).toHaveLength(0)
      expect(
        (
          await db.pool.query(
            "SELECT 1 FROM project_assistant.memory_history_bindings WHERE state='retired'"
          )
        ).rows
      ).toHaveLength(2)
    })

    it('also retires a withdrawn current-projection discussion without a context version change', async () => {
      const turn = await original()
      const current = createMemoryCoreClient({
        url: server.url,
        apiKey: 'fixture-key',
        serviceId: 'history-proof',
        semanticProtocol: 'orca-semantic-v1'
      })
      const synchronize = createMemorySync({
        pool: db.applicationPool,
        memory: current,
        fitsWrite: current.fitsWrite,
        config: { recheckDelayMs: 0 }
      })
      ok(await synchronize.syncProject({ identity, projectId: turn.project.id, signal }))
      expect(server.rows).toHaveLength(2)
      await db.pool.query(
        'INSERT INTO project_assistant.withdrawn_messages(message_id) VALUES($1)',
        [turn.message.id]
      )
      ok(await synchronize.syncProject({ identity, projectId: turn.project.id, signal }))
      expect(server.rows).toHaveLength(0)
      expect(ok(await synchronize.status({ identity, projectId: turn.project.id }))).toMatchObject({
        kind: 'synced'
      })
    })

    it('pauses indexing and history reads when the workspace switch is disabled', async () => {
      await original()
      await db.pool.query('UPDATE project_assistant.long_conversation_workspaces SET enabled=false')
      expect(await sync().runOnce(signal)).toBe(false)
      expect(await recall()).toMatchObject({ records: [] })
      expect(server.historyRows).toHaveLength(2)
    })
  }
)
