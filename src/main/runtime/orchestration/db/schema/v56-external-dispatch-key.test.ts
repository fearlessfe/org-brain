import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import { OrchestrationError } from '../../orchestration-error'
import { SCHEMA_VERSION } from '../contract-constants'
import { OrchestrationDb } from '../orchestration-db'
import { dropDerivedDeliverySchema } from './derived-delivery-test-fixture'
import { resolveOrchestrationMigrationStartVersion } from './orchestration-schema-version-skew'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function tempDbPath(prefix: string): string {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  directories.push(directory)
  return join(directory, 'orchestration.db')
}

describe('schema v56 external_dispatch_key migration and deduplication', () => {
  it('upgrades a v55 database with NULL worker dispatches to v56 and enforces partial uniqueness', () => {
    const dbPath = tempDbPath('orca-v56-upgrade-')
    const seedDb = new OrchestrationDb(dbPath)
    const run = seedDb.createRun({
      objective: 'v55 seed',
      coordinatorHandle: 'coord',
      coordinatorPaneKey: 'tab:11111111-1111-4111-8111-111111111111'
    })
    const taskOne = seedDb.createTask({ runId: run.id, spec: 'one' })
    const taskTwo = seedDb.createTask({ runId: run.id, spec: 'two' })
    seedDb.createStartingWorkerDispatch({
      taskId: taskOne.id,
      startOptions: { mode: 'terminal' },
      creator: { kind: 'system' },
      maxDepth: 3
    })
    seedDb.createStartingWorkerDispatch({
      taskId: taskTwo.id,
      startOptions: { mode: 'terminal' },
      creator: { kind: 'system' },
      maxDepth: 3
    })
    seedDb.close()

    const raw = new Database(dbPath)
    dropDerivedDeliverySchema(raw)
    raw.exec('DROP INDEX IF EXISTS worker_dispatches_external_dispatch_key_uidx')
    raw.exec('ALTER TABLE worker_dispatches DROP COLUMN external_dispatch_key')
    raw.pragma('user_version = 55')
    expect(resolveOrchestrationMigrationStartVersion(raw, 55, SCHEMA_VERSION)).toBe(55)
    raw.close()

    const upgraded = new OrchestrationDb(dbPath)
    try {
      expect(upgraded.db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION)
      expect(upgraded.hasColumn('worker_dispatches', 'external_dispatch_key')).toBe(true)

      const index = upgraded.db
        .prepare(
          "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'worker_dispatches_external_dispatch_key_uidx'"
        )
        .get()
      expect(index?.sql).toContain('WHERE external_dispatch_key IS NOT NULL')

      // Multiple NULL rows must still be permitted after upgrade.
      const taskThree = upgraded.createTask({ runId: run.id, spec: 'three' })
      const three = upgraded.createStartingWorkerDispatch({
        taskId: taskThree.id,
        startOptions: {},
        creator: { kind: 'system' },
        maxDepth: 3
      })
      expect(three.worker.external_dispatch_key).toBeNull()

      // Version-skew probe: if stamped 56 without index, next open restores the index.
      upgraded.db.exec('DROP INDEX worker_dispatches_external_dispatch_key_uidx')
    } finally {
      upgraded.close()
    }

    const repaired = new OrchestrationDb(dbPath)
    try {
      const index = repaired.db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'worker_dispatches_external_dispatch_key_uidx'"
        )
        .get()
      expect(index?.name).toBe('worker_dispatches_external_dispatch_key_uidx')

      // Raw duplicate non-null external_dispatch_key must violate the partial unique index.
      const taskFour = repaired.createTask({ runId: run.id, spec: 'four' })
      repaired.createStartingWorkerDispatch({
        taskId: taskFour.id,
        startOptions: {},
        creator: { kind: 'system' },
        maxDepth: 3,
        externalDispatchKey: 'raw-unique-key'
      })
      expect(() =>
        repaired.db
          .prepare(
            `INSERT INTO worker_dispatches (dispatch_id, start_options, external_dispatch_key)
             VALUES ('ctx_raw_dup', '{}', 'raw-unique-key')`
          )
          .run()
      ).toThrow(/UNIQUE constraint failed: worker_dispatches\.external_dispatch_key/)
    } finally {
      repaired.close()
    }
  })

  it('persists externalDispatchKey, queries by key, and rejects duplicates without creating Tasks or Dispatches', () => {
    const dbPath = tempDbPath('orca-v56-dedupe-')
    const db = new OrchestrationDb(dbPath)
    try {
      const run = db.createRun({
        objective: 'dedupe',
        coordinatorHandle: 'coord',
        coordinatorPaneKey: 'tab:22222222-2222-4222-8222-222222222222'
      })

      const first = db.createStartingWorkerDispatch({
        taskSpec: 'first task',
        taskRunId: run.id,
        startOptions: { executionPolicy: 'read-only' },
        creator: { kind: 'system' },
        maxDepth: 3,
        externalDispatchKey: 'dispatch-key-123'
      })

      expect(first.worker.external_dispatch_key).toBe('dispatch-key-123')
      expect(db.getWorkerDispatchByExternalKey('dispatch-key-123')?.dispatch_id).toBe(
        first.dispatch.id
      )
      expect(db.getWorkerDispatchByExternalKey('missing-key')).toBeUndefined()

      let caught: unknown
      try {
        db.createStartingWorkerDispatch({
          taskSpec: 'duplicate should roll back completely',
          taskRunId: run.id,
          startOptions: { executionPolicy: 'read-only' },
          creator: { kind: 'system' },
          maxDepth: 3,
          externalDispatchKey: 'dispatch-key-123'
        })
      } catch (error) {
        caught = error
      }

      expect(caught).toBeInstanceOf(OrchestrationError)
      if (!(caught instanceof OrchestrationError)) {
        throw caught
      }
      expect(caught.code).toBe('request_mismatch')
      expect(caught.data).toMatchObject({
        effectsApplied: false,
        externalDispatchKey: 'dispatch-key-123',
        dispatchId: first.dispatch.id
      })

      const taskCount = db.db
        .prepare('SELECT COUNT(*) AS count FROM tasks WHERE run_id = ?')
        .get(run.id)
      const dispatchCount = db.db.prepare('SELECT COUNT(*) AS count FROM worker_dispatches').get()
      expect(taskCount?.count).toBe(1)
      expect(dispatchCount?.count).toBe(1)
    } finally {
      db.close()
    }
  })
})
