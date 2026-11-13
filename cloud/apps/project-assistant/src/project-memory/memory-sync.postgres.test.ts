import { randomUUID } from 'node:crypto'
import type { ProjectId } from '@orca-cloud/project-assistant-contract'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  contextIdentity as identity,
  contextOk as ok,
  otherContextIdentity as other
} from '../../test-support/project-context-database.js'
import {
  createMemoryDatabase,
  memoryMigrations
} from '../../test-support/project-memory-database.js'
import { createMemorySync } from './memory-sync.js'
import { MemoryBindingSchema, bindingColumns } from './memory-source-state.js'
import { applyMigrations } from '../postgres/apply-migrations.js'
import { acquireMemorySyncClaim, memoryClaimTransaction } from './memory-sync-claim.js'

const signal = () => new AbortController().signal

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'P07 PostgreSQL memory synchronization',
  () => {
    let db: Awaited<ReturnType<typeof createMemoryDatabase>>
    beforeAll(async () => {
      db = await createMemoryDatabase()
    })
    afterAll(async () => {
      await db?.close()
    })
    const sync = (projectId: ProjectId) =>
      db.sync.syncProject({ identity, projectId, signal: signal() }).then(ok)
    const rows = async (projectId: string) =>
      (
        await db.pool.query<Record<string, unknown>>(
          `SELECT ${bindingColumns} FROM project_assistant.memory_bindings WHERE project_id=$1 ORDER BY context_version`,
          [projectId]
        )
      ).rows.map((row) => MemoryBindingSchema.parse(row))

    it('preserves context and same-transaction outbox while memory is offline, then recovers', async () => {
      const project = await db.project()
      const saved = await db.update(project.id, 0)
      expect(ok(await db.sync.status({ identity, projectId: project.id }))).toMatchObject({
        kind: 'pending',
        contextVersion: 1
      })
      db.server.failNext({
        path: '/v3/conversation/query',
        kind: 'response',
        status: 503,
        body: {}
      })
      expect(await sync(project.id)).toMatchObject({
        kind: 'processed',
        status: { kind: 'degraded', reason: 'unavailable' }
      })
      expect(
        ok(await db.contextDomain.getContext({ identity, input: { projectId: project.id } }))
      ).toEqual(saved)
      expect(
        (
          await db.pool.query(
            'SELECT * FROM project_assistant.context_sync_outbox WHERE project_id=$1',
            [project.id]
          )
        ).rows
      ).toHaveLength(1)
      expect(await sync(project.id)).toMatchObject({
        status: { kind: 'synced', contextVersion: 1 }
      })
      expect((await rows(project.id))[0]).toMatchObject({ state: 'synced', attempts: 2 })
    })

    it('reconciles an applied write with a lost response without adding it again', async () => {
      const project = await db.project()
      await db.update(project.id, 0)
      const before = db.server.calls.filter((call) => call.path.endsWith('/add')).length
      db.server.failNext({ path: '/v3/conversation/add', kind: 'disconnect' })
      expect(await sync(project.id)).toMatchObject({ status: { kind: 'degraded' } })
      expect(await sync(project.id)).toMatchObject({ status: { kind: 'synced' } })
      expect(db.server.calls.filter((call) => call.path.endsWith('/add')).length - before).toBe(1)
      expect((await rows(project.id))[0]?.remoteIds).toHaveLength(1)
    })

    it('serializes concurrent workers per project while other projects keep progressing', async () => {
      const project = await db.project()
      const separate = await db.project()
      await db.update(project.id, 0)
      await db.update(separate.id, 0)
      let entered = () => {}
      const ready = new Promise<void>((resolve) => {
        entered = resolve
      })
      let release = () => {}
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const slow = createMemorySync({
        fitsWrite: db.memory.fitsWrite,
        pool: db.applicationPool,
        memory: {
          ...db.memory,
          async write(input) {
            entered()
            await gate
            return db.memory.write(input)
          }
        }
      })
      const first = slow.syncProject({ identity, projectId: project.id, signal: signal() })
      try {
        await ready
        expect(await sync(project.id)).toEqual({ kind: 'busy' })
        expect(await sync(separate.id)).toMatchObject({ status: { kind: 'synced' } })
      } finally {
        release()
      }
      expect(ok(await first)).toMatchObject({ status: { kind: 'synced' } })
      expect(await rows(project.id)).toHaveLength(1)
    })

    it('fences an expired worker after takeover and resumes its durable pending binding', async () => {
      const project = await db.project()
      await db.update(project.id, 0)
      let entered = () => {}
      const ready = new Promise<void>((resolve) => {
        entered = resolve
      })
      let release = () => {}
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const slow = createMemorySync({
        fitsWrite: db.memory.fitsWrite,
        pool: db.applicationPool,
        memory: {
          ...db.memory,
          async write(input) {
            entered()
            await gate
            return db.memory.write(input)
          }
        }
      })
      const first = slow.syncProject({ identity, projectId: project.id, signal: signal() })
      try {
        await ready
        await db.pool.query(
          "UPDATE project_assistant.memory_sync_claims SET lease_until=clock_timestamp()-interval '1 second' WHERE project_id=$1",
          [project.id]
        )
        expect(await sync(project.id)).toMatchObject({ status: { kind: 'synced' } })
      } finally {
        release()
      }
      expect(await first).toMatchObject({ kind: 'error', error: { code: 'service-unavailable' } })
      expect((await rows(project.id))[0]).toMatchObject({ state: 'synced', attempts: 1 })
    })

    it('keeps a deleted fact inactive when a displaced worker writes it late', async () => {
      const project = await db.project()
      const context = await db.update(project.id, 0)
      const entry = context.entries[0]
      if (!entry) throw new Error('Missing entry')
      let entered = () => {}
      const ready = new Promise<void>((resolve) => {
        entered = resolve
      })
      let release = () => {}
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const slow = createMemorySync({
        fitsWrite: db.memory.fitsWrite,
        pool: db.applicationPool,
        memory: {
          ...db.memory,
          async write(input) {
            entered()
            await gate
            return db.memory.write(input)
          }
        }
      })
      const first = slow.syncProject({ identity, projectId: project.id, signal: signal() })
      try {
        await ready
        await db.update(project.id, 1, [
          { kind: 'remove', entryId: entry.id, source: { kind: 'manual' } }
        ])
        await db.pool.query(
          "UPDATE project_assistant.memory_sync_claims SET lease_until=clock_timestamp()-interval '1 second' WHERE project_id=$1",
          [project.id]
        )
        expect(await sync(project.id)).toMatchObject({
          status: { kind: 'synced', contextVersion: 2 }
        })
      } finally {
        release()
      }
      expect(await first).toMatchObject({ kind: 'error', error: { code: 'service-unavailable' } })
      expect(
        ok(
          await db.recall.query({
            identity,
            projectId: project.id,
            text: 'Web only',
            limit: 10,
            signal: signal()
          })
        )
      ).toEqual({ kind: 'degraded', reason: 'invalid-source', records: [] })
      await sync(project.id)
      expect(
        ok(
          await db.recall.query({
            identity,
            projectId: project.id,
            text: 'Web only',
            limit: 10,
            signal: signal()
          })
        )
      ).toEqual({ kind: 'available', mode: 'keyword', records: [] })
    })

    it('coalesces untouched obsolete outbox versions into the latest complete context', async () => {
      const project = await db.project()
      const first = await db.update(project.id, 0)
      const entry = first.entries[0]
      if (!entry) throw new Error('Missing fixture entry')
      await db.update(project.id, 1, [
        { kind: 'replace', entryId: entry.id, text: 'Desktop only', source: { kind: 'manual' } }
      ])
      expect(await sync(project.id)).toMatchObject({
        status: { kind: 'synced', contextVersion: 2 }
      })
      const bindings = await rows(project.id)
      expect(bindings).toHaveLength(1)
      expect(bindings[0]?.record.text).toBe('Desktop only')
      expect(
        (
          await db.pool.query(
            'SELECT * FROM project_assistant.context_sync_outbox WHERE project_id=$1',
            [project.id]
          )
        ).rows
      ).toHaveLength(2)
    })

    it('deletes obsolete records, reconciles a lost delete response and watches for late duplicates', async () => {
      const project = await db.project()
      const first = await db.update(project.id, 0)
      await sync(project.id)
      const binding = (await rows(project.id))[0]
      const entry = first.entries[0]
      if (!binding || !entry) throw new Error('Missing fixture')
      const upstream = db.server.rows.find((row) => binding.remoteIds.includes(row.id))
      if (!upstream) throw new Error('Missing upstream')
      const late = { ...upstream, id: `late-${randomUUID()}` }
      await db.update(project.id, 1, [
        { kind: 'remove', entryId: entry.id, source: { kind: 'manual' } }
      ])
      db.server.failNext({ path: '/v3/conversation/delete', kind: 'disconnect' })
      await sync(project.id)
      expect((await rows(project.id))[0]).toMatchObject({ state: 'retired', remoteIds: [] })
      db.server.rows.push(late)
      await sync(project.id)
      expect(db.server.rows.some((row) => row.id === late.id)).toBe(false)
      expect((await rows(project.id))[0]).toMatchObject({ state: 'retired', attempts: 3 })
    })

    it('records every duplicate remote ID under one stable logical binding', async () => {
      const project = await db.project()
      await db.update(project.id, 0)
      await sync(project.id)
      const binding = (await rows(project.id))[0]
      if (!binding) throw new Error('Missing binding')
      const upstream = db.server.rows.find((row) => binding.remoteIds.includes(row.id))
      if (!upstream) throw new Error('Missing upstream')
      db.server.rows.push({ ...upstream, id: `duplicate-${randomUUID()}` })
      await sync(project.id)
      expect((await rows(project.id))[0]?.remoteIds).toHaveLength(2)
      expect(
        ok(
          await db.recall.query({
            identity,
            projectId: project.id,
            text: 'Web only',
            limit: 10,
            signal: signal()
          })
        )
      ).toMatchObject({ kind: 'available', records: [{ text: 'Web only' }] })
    })

    it('defers new indexing while old cleanup fails and exposes that failure separately', async () => {
      const project = await db.project()
      const saved = await db.update(project.id, 0)
      await sync(project.id)
      const entry = saved.entries[0]
      if (!entry) throw new Error('Missing entry')
      await db.update(project.id, 1, [
        { kind: 'replace', entryId: entry.id, text: 'Desktop only', source: { kind: 'manual' } }
      ])
      const adds = db.server.calls.filter((call) => call.path.endsWith('/add')).length
      db.server.failNext({
        path: '/v3/conversation/query',
        kind: 'response',
        status: 503,
        body: {}
      })
      expect(await sync(project.id)).toMatchObject({
        status: {
          kind: 'pending',
          contextVersion: 2,
          cleanup: { kind: 'degraded', reason: 'unavailable' }
        }
      })
      expect(db.server.calls.filter((call) => call.path.endsWith('/add'))).toHaveLength(adds)
      expect(await sync(project.id)).toMatchObject({
        status: {
          kind: 'synced',
          contextVersion: 2,
          cleanup: { kind: 'clear-at-last-check' }
        }
      })
      expect(
        ok(
          await db.recall.query({
            identity,
            projectId: project.id,
            text: 'Desktop only',
            limit: 10,
            signal: signal()
          })
        )
      ).toMatchObject({ kind: 'available', records: [{ text: 'Desktop only' }] })
    })

    it('bounds work per invocation and retries with a persisted delay', async () => {
      const project = await db.project()
      await db.update(
        project.id,
        0,
        ['First', 'Second'].map((text) => ({
          kind: 'add',
          category: 'background',
          text,
          source: { kind: 'manual' }
        }))
      )
      const bounded = createMemorySync({
        fitsWrite: db.memory.fitsWrite,
        pool: db.applicationPool,
        memory: db.memory,
        config: { maxRecordsPerRun: 1 }
      })
      const run = () =>
        bounded.syncProject({ identity, projectId: project.id, signal: signal() }).then(ok)
      db.server.failNext({
        path: '/v3/conversation/query',
        kind: 'response',
        status: 503,
        body: {}
      })
      expect(await run()).toMatchObject({ processed: 1, status: { kind: 'degraded' } })
      expect(await run()).toMatchObject({ processed: 1, status: { kind: 'degraded' } })
      expect(await run()).toMatchObject({ processed: 0 })
      await db.pool.query(
        "UPDATE project_assistant.memory_bindings SET next_attempt_at='-infinity' WHERE project_id=$1 AND state='unverifiable'",
        [project.id]
      )
      expect(await run()).toMatchObject({ processed: 1, status: { kind: 'synced' } })
    })

    it('rejects foreign or revoked members, archived writes and pre-cancelled work before upstream access', async () => {
      const project = await db.project()
      await db.update(project.id, 0)
      const before = db.server.calls.length
      expect(
        await db.sync.syncProject({ identity: other, projectId: project.id, signal: signal() })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      expect(
        await db.sync.syncProject({ identity, projectId: project.id, signal: AbortSignal.abort() })
      ).toMatchObject({ kind: 'error', error: { code: 'cancelled' } })
      await db.pool.query("UPDATE project_assistant.projects SET status='archived' WHERE id=$1", [
        project.id
      ])
      expect(
        await db.sync.syncProject({ identity, projectId: project.id, signal: signal() })
      ).toMatchObject({ kind: 'error', error: { code: 'project-archived' } })
      await db.pool.query(
        "UPDATE project_assistant.project_members SET status='revoked' WHERE project_id=$1",
        [project.id]
      )
      expect(await db.sync.status({ identity, projectId: project.id })).toMatchObject({
        kind: 'error',
        error: { code: 'not-found' }
      })
      expect(db.server.calls).toHaveLength(before)
    })

    it('rolls back a checkpoint when its lease expires during the transaction', async () => {
      const project = await db.project()
      await db.update(project.id, 0)
      await sync(project.id)
      const before = await rows(project.id)
      const claim = await acquireMemorySyncClaim({
        pool: db.applicationPool,
        identity,
        projectId: project.id,
        leaseMs: 5000
      })
      if (!claim) throw new Error('Missing claim')
      await expect(
        memoryClaimTransaction(
          { pool: db.applicationPool, claim, leaseMs: 5000 },
          async (client) => {
            await client.query(
              "UPDATE project_assistant.memory_bindings SET state='unverifiable',failure_reason='unavailable' WHERE project_id=$1",
              [project.id]
            )
            await client.query(
              "UPDATE project_assistant.memory_sync_claims SET lease_until=clock_timestamp()-interval '1 second' WHERE project_id=$1",
              [project.id]
            )
          }
        )
      ).rejects.toMatchObject({ detail: { code: 'service-unavailable' } })
      expect(
        await acquireMemorySyncClaim({
          pool: db.applicationPool,
          identity,
          projectId: project.id,
          leaseMs: 5000
        })
      ).toBeNull()
      expect(await rows(project.id)).toEqual(before)
    })

    it('reapplies the full migration chain without losing bindings or outbox history', async () => {
      const project = await db.project()
      await db.update(project.id, 0)
      await sync(project.id)
      const before = await rows(project.id)
      await applyMigrations(db.pool, memoryMigrations())
      expect(await rows(project.id)).toEqual(before)
    })
  }
)
