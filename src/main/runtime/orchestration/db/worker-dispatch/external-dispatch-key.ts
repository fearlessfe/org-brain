import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationDb } from '../orchestration-db'

export function duplicateExternalDispatchKeyError(
  externalDispatchKey: string,
  dispatchId?: string
): OrchestrationError {
  return new OrchestrationError(
    'request_mismatch',
    `External dispatch key "${externalDispatchKey}" has already been used${dispatchId ? ` by dispatch ${dispatchId}` : ''}. No effects were applied.`,
    {
      effectsApplied: false,
      externalDispatchKey,
      ...(dispatchId ? { dispatchId } : {})
    }
  )
}

export function assertExternalDispatchKeyUnused(
  db: OrchestrationDb,
  externalDispatchKey: string
): void {
  const existing = db.getWorkerDispatchByExternalKey(externalDispatchKey)
  if (existing) {
    throw duplicateExternalDispatchKeyError(externalDispatchKey, existing.dispatch_id)
  }
}

export function isExternalDispatchKeyUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }
  const errcode = 'errcode' in error ? error.errcode : undefined
  const message = 'message' in error ? error.message : undefined
  const isConstraint = typeof errcode === 'number' && (errcode & 0xff) === 19
  return (
    typeof message === 'string' &&
    message.includes('worker_dispatches.external_dispatch_key') &&
    (isConstraint || message.includes('UNIQUE constraint failed'))
  )
}

/** Newest-first dispatch ids whose external key starts with `prefix` — index-bounded, for sweeping an executor's own workers. */
export function listWorkerDispatchIdsByExternalKeyPrefix(
  db: OrchestrationDb,
  prefix: string
): string[] {
  const upper = prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)
  return db.db
    .prepare(
      `SELECT dispatch_id FROM worker_dispatches
        WHERE external_dispatch_key >= ? AND external_dispatch_key < ?
        ORDER BY rowid DESC`
    )
    .all(prefix, upper)
    .map((row) => String(row.dispatch_id))
}

export function insertStartingWorkerDispatchRow(
  db: OrchestrationDb,
  params: {
    dispatchId: string
    runtimeEpoch?: string
    startOptions: unknown
    externalDispatchKey?: string
  }
): void {
  try {
    db.db
      .prepare(
        `INSERT INTO worker_dispatches (
           dispatch_id, runtime_epoch, state, stage, start_options, external_dispatch_key
         ) VALUES (?, ?, 'starting', 'accepted', ?, ?)`
      )
      .run(
        params.dispatchId,
        params.runtimeEpoch ?? null,
        JSON.stringify(params.startOptions),
        params.externalDispatchKey ?? null
      )
  } catch (error) {
    if (params.externalDispatchKey && isExternalDispatchKeyUniqueViolation(error)) {
      const existing = db.getWorkerDispatchByExternalKey(params.externalDispatchKey)
      throw duplicateExternalDispatchKeyError(params.externalDispatchKey, existing?.dispatch_id)
    }
    throw error
  }
}
