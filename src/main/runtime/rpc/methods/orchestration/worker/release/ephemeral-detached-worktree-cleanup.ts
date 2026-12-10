import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { listWorkerDispatchIdsByExternalKeyPrefix } from '../../../../../orchestration/db/worker-dispatch/external-dispatch-key'
import {
  decideWorkerTerminalRelease,
  WORKER_SETTLED_STATES
} from '../../../../../orchestration/terminal-authority/release/worker-terminal-ownership'

type EphemeralWorktreeRemovalRuntime = {
  removeManagedWorktree?(
    selector: string,
    options?: {
      force?: boolean
      runHooks?: boolean
      waitForBackgroundRemoval?: boolean
    }
  ): Promise<unknown>
}

type EphemeralCleanupSweepRuntime = EphemeralWorktreeRemovalRuntime & {
  getOrchestrationDb(): OrchestrationDb
  showManagedWorktree(selector: string): Promise<unknown>
}

export function extractEphemeralDetachedWorktreeIds(
  effectsJson: string | null | undefined
): string[] {
  if (!effectsJson) {
    return []
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(effectsJson)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) {
    return []
  }
  const ids = new Set<string>()
  for (const item of parsed) {
    if (
      typeof item === 'object' &&
      item !== null &&
      'kind' in item &&
      item.kind === 'worktree' &&
      'action' in item &&
      item.action === 'created_ephemeral_detached' &&
      'id' in item &&
      typeof item.id === 'string' &&
      item.id.length > 0
    ) {
      ids.add(item.id)
    }
  }
  return [...ids]
}

/** True once nothing (pane, chat, takeover, transfer) still holds the worker's terminal, so its ephemeral worktree may go. */
export function workerTerminalCustodySettled(db: OrchestrationDb, dispatchId: string): boolean {
  const resource = db.getWorkerTerminalResourceByOwner(dispatchId)
  return !resource || decideWorkerTerminalRelease(resource).action === 'already_released'
}

/** Removes ephemeral `new-detached` worktrees created for read-only inspection without running archive hooks or touching main checkouts. */
export async function cleanupEphemeralDetachedWorkerWorktree(
  runtime: EphemeralWorktreeRemovalRuntime,
  db: OrchestrationDb,
  dispatchId: string
): Promise<void> {
  if (typeof runtime.removeManagedWorktree !== 'function') {
    return
  }
  const worker = db.getWorkerDispatch(dispatchId)
  if (!worker) {
    return
  }
  const worktreeIds = extractEphemeralDetachedWorktreeIds(worker.effects)
  for (const worktreeId of worktreeIds) {
    try {
      await runtime.removeManagedWorktree(`id:${worktreeId}`, {
        force: true,
        runHooks: false,
        waitForBackgroundRemoval: true
      })
    } catch (error) {
      if (error instanceof Error && error.message === 'selector_not_found') {
        continue
      }
      console.warn(
        '[orchestration] failed to remove ephemeral detached worktree',
        dispatchId,
        worktreeId,
        error
      )
    }
  }
}

const EPHEMERAL_SWEEP_INTERVAL_MS = 60_000
const EPHEMERAL_SWEEP_BATCH_SIZE = 500

async function ephemeralWorktreePresent(
  runtime: EphemeralCleanupSweepRuntime,
  worktreeId: string
): Promise<boolean> {
  try {
    await runtime.showManagedWorktree(`id:${worktreeId}`)
    return true
  } catch (error) {
    if (error instanceof Error && error.message === 'selector_not_found') {
      return false
    }
    throw error
  }
}

export type EphemeralDetachedCleanupSweeper = (
  runtime: EphemeralCleanupSweepRuntime | null | undefined,
  externalDispatchKeyPrefix: string
) => Promise<void>

/** Retries removals a busy path or file lock skipped. Bounded per pass, so a long history never slows the poll cycle. */
export function createEphemeralDetachedCleanupSweeper(): EphemeralDetachedCleanupSweeper {
  let verifiedRuntime: EphemeralCleanupSweepRuntime | null = null
  let verifiedClean = new Set<string>()
  let lastSweepAt = Number.NEGATIVE_INFINITY
  return async (runtime, externalDispatchKeyPrefix) => {
    if (!runtime || Date.now() - lastSweepAt < EPHEMERAL_SWEEP_INTERVAL_MS) {
      return
    }
    lastSweepAt = Date.now()
    if (verifiedRuntime !== runtime) {
      verifiedRuntime = runtime
      verifiedClean = new Set()
    }
    const db = runtime.getOrchestrationDb()
    let examined = 0
    for (const dispatchId of listWorkerDispatchIdsByExternalKeyPrefix(
      db,
      externalDispatchKeyPrefix
    )) {
      if (verifiedClean.has(dispatchId)) {
        continue
      }
      if (examined === EPHEMERAL_SWEEP_BATCH_SIZE) {
        break
      }
      examined += 1
      const worker = db.getWorkerDispatch(dispatchId)
      if (!worker) {
        verifiedClean.add(dispatchId)
        continue
      }
      if (
        !WORKER_SETTLED_STATES.includes(worker.state) ||
        !workerTerminalCustodySettled(db, dispatchId)
      ) {
        continue
      }
      let present = false
      for (const worktreeId of extractEphemeralDetachedWorktreeIds(worker.effects)) {
        present = (await ephemeralWorktreePresent(runtime, worktreeId)) || present
      }
      if (present) {
        await cleanupEphemeralDetachedWorkerWorktree(runtime, db, dispatchId)
      } else {
        verifiedClean.add(dispatchId)
      }
    }
  }
}
