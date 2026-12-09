import type { OrchestrationDb } from '../orchestration-db'

/** Add worker_dispatches.external_dispatch_key and its partial unique index for idempotent worker dispatches. */
export function migrateV56(this: OrchestrationDb, current: number): void {
  if (current >= 56) {
    return
  }
  if (!this.hasColumn('worker_dispatches', 'external_dispatch_key')) {
    this.db.exec('ALTER TABLE worker_dispatches ADD COLUMN external_dispatch_key TEXT')
  }
  this.db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS worker_dispatches_external_dispatch_key_uidx
      ON worker_dispatches(external_dispatch_key)
      WHERE external_dispatch_key IS NOT NULL
  `)
}
