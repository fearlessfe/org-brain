import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createContextDatabase,
  contextIdentity as identity,
  contextOk as ok
} from '../../test-support/project-context-database.js'
import {
  createMemoryDatabase,
  memoryMigrations
} from '../../test-support/project-memory-database.js'
import { createMemorySync } from './memory-sync.js'
import { createMemorySyncWorker } from './memory-sync-worker.js'
import { applyMigrations } from '../postgres/apply-migrations.js'
import { randomUUID } from 'node:crypto'

const signal = () => new AbortController().signal

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'P07 background outbox discovery',
  () => {
    let db: Awaited<ReturnType<typeof createMemoryDatabase>>
    beforeAll(async () => {
      db = await createMemoryDatabase()
    })
    afterAll(async () => {
      await db?.close()
    })

    it('discovers committed outbox work and keeps each polling pass bounded', async () => {
      const first = await db.project()
      const second = await db.project()
      await db.update(first.id, 0)
      await db.update(second.id, 0)
      const sync = createMemorySync({
        fitsWrite: db.memory.fitsWrite,
        pool: db.applicationPool,
        memory: db.memory
      })
      const worker = createMemorySyncWorker({
        pool: db.applicationPool,
        sync,
        issuer: identity.issuer,
        projectLimit: 1
      })
      const firstPass = ok(await worker.runOnce(signal()))
      const secondPass = ok(await worker.runOnce(signal()))
      expect(firstPass).toHaveLength(1)
      expect(secondPass).toHaveLength(1)
      expect(new Set([...firstPass, ...secondPass].map((report) => report.projectId))).toEqual(
        new Set([first.id, second.id])
      )
      expect(ok(await sync.status({ identity, projectId: first.id }))).toMatchObject({
        kind: 'synced'
      })
      expect(ok(await sync.status({ identity, projectId: second.id }))).toMatchObject({
        kind: 'synced'
      })
      expect(ok(await worker.runOnce(signal()))).toHaveLength(0)
    })

    it('excludes archived and revoked projects and stops on cancellation', async () => {
      const archived = await db.project()
      const revoked = await db.project()
      await db.update(archived.id, 0)
      await db.update(revoked.id, 0)
      await db.pool.query("UPDATE project_assistant.projects SET status='archived' WHERE id=$1", [
        archived.id
      ])
      await db.pool.query(
        "UPDATE project_assistant.project_members SET status='revoked' WHERE project_id=$1",
        [revoked.id]
      )
      const worker = createMemorySyncWorker({
        pool: db.applicationPool,
        sync: db.sync,
        issuer: identity.issuer
      })
      expect(ok(await worker.runOnce(signal()))).toEqual([])
      const calls = db.server.calls.length
      await worker.run(AbortSignal.abort())
      expect(db.server.calls).toHaveLength(calls)
    })

    it('upgrades an existing context/outbox database then indexes without rewriting formal facts', async () => {
      const prior = await createContextDatabase()
      try {
        const project = await prior.project()
        const saved = ok(
          await prior.contextDomain.patchContext({
            identity,
            input: {
              projectId: project.id,
              requestId: randomUUID(),
              expectedVersion: 0,
              patch: [
                {
                  kind: 'add',
                  category: 'constraint',
                  text: 'Preserved on upgrade',
                  source: { kind: 'manual' }
                }
              ]
            }
          })
        )
        await applyMigrations(prior.pool, memoryMigrations())
        await prior.grantRuntime()
        const sync = createMemorySync({
          fitsWrite: db.memory.fitsWrite,
          pool: prior.applicationPool,
          memory: db.memory
        })
        const worker = createMemorySyncWorker({
          pool: prior.applicationPool,
          sync,
          issuer: identity.issuer
        })
        expect(ok(await worker.runOnce(signal()))).toHaveLength(1)
        expect(ok(await sync.status({ identity, projectId: project.id }))).toMatchObject({
          kind: 'synced',
          contextVersion: 1
        })
        expect(
          ok(await prior.contextDomain.getContext({ identity, input: { projectId: project.id } }))
        ).toEqual(saved)
        expect(
          (
            await prior.pool.query(
              'SELECT id FROM project_assistant.context_sync_outbox WHERE project_id=$1',
              [project.id]
            )
          ).rows
        ).toHaveLength(1)
      } finally {
        await prior.close()
      }
    })
  }
)
