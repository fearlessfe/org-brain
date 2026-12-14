import type {
  LocalDispatchDiffStatsLedger,
  LocalDispatchNativeWorkerPhase,
  LocalDispatchNativeWorkerSnapshot
} from '../../shared/project-assistant-host'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { WorkerDispatchRow } from '../runtime/orchestration/db/orchestration-records'
import { runTaskFolderGit } from '../runtime/workspaces/task-folder/task-folder-git'
import {
  verifyDesktopDispatchDeliveryPolicy,
  type DesktopDispatchDeliveryBaseline
} from './desktop-local-dispatch-delivery'

async function computeWorktreeDiffStats(
  runtime: OrcaRuntimeService,
  worktreeId: string | null
): Promise<LocalDispatchDiffStatsLedger | null> {
  if (!worktreeId) {
    return null
  }
  try {
    const wt = await runtime.showManagedWorktree(`id:${worktreeId}`)
    const [numstat, porcelain] = await Promise.all([
      runTaskFolderGit(wt.path, ['diff', '--numstat', 'HEAD']).catch(() => ''),
      runTaskFolderGit(wt.path, ['status', '--porcelain']).catch(() => '')
    ])
    let filesChanged = 0
    let insertions = 0
    let deletions = 0
    for (const line of numstat.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) {
        continue
      }
      const [addedRaw, deletedRaw] = trimmed.split('\t')
      filesChanged += 1
      const added = Number.parseInt(addedRaw ?? '0', 10)
      const deleted = Number.parseInt(deletedRaw ?? '0', 10)
      if (Number.isFinite(added) && added > 0) {
        insertions += added
      }
      if (Number.isFinite(deleted) && deleted > 0) {
        deletions += deleted
      }
    }
    const untrackedCount = porcelain.split('\n').filter((line) => line.startsWith('?? ')).length
    return {
      filesChanged: filesChanged + untrackedCount,
      insertions,
      deletions
    }
  } catch {
    return null
  }
}

/** A preview needs the worker's PTY id, not its durable handle: only the process that minted a handle can resolve it, while the PTY outlives it in the daemon. */
function liveWorkerPtyId(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  worker: WorkerDispatchRow
): string | null {
  const durable = worker.agent_terminal_handle
  if (!durable) {
    return null
  }
  try {
    const bound = runtime.getTerminalPtyIdForHandle(durable)
    if (bound !== null) {
      return bound
    }
    const resource = db.getWorkerTerminalResourceByOwner(worker.dispatch_id)
    const reminted = resource?.process_incarnation
      ? runtime.resolveTerminalHandleByProcessIncarnation(
          resource.process_incarnation,
          resource.host_scope
        )
      : null
    return reminted ? runtime.getTerminalPtyIdForHandle(reminted) : null
  } catch {
    return null
  }
}

export async function projectNativeWorkerRow(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  worker: WorkerDispatchRow,
  action: 'inspect' | 'modify',
  deliveryBaseline?: DesktopDispatchDeliveryBaseline
): Promise<LocalDispatchNativeWorkerSnapshot> {
  const dispatchCtx = db.getDispatchContextById(worker.dispatch_id)
  const task = dispatchCtx ? db.getTask(dispatchCtx.task_id) : undefined

  const hasPendingQuestion = Boolean(
    db.db
      .prepare(
        "SELECT 1 FROM question_threads WHERE dispatch_id = ? AND status = 'pending' LIMIT 1"
      )
      .get(worker.dispatch_id)
  )
  const hasPendingGate = Boolean(
    (task &&
      db.db
        .prepare("SELECT 1 FROM decision_gates WHERE task_id = ? AND status = 'pending' LIMIT 1")
        .get(task.id)) ||
    (dispatchCtx &&
      db.db
        .prepare(
          "SELECT 1 FROM messages WHERE run_id = ? AND type = 'decision_gate' AND read = 0 LIMIT 1"
        )
        .get(dispatchCtx.run_id))
  )

  let phase: LocalDispatchNativeWorkerPhase = 'running'
  if (
    worker.state === 'succeeded' ||
    task?.status === 'completed' ||
    dispatchCtx?.status === 'completed'
  ) {
    phase = 'completed'
  } else if (
    worker.state === 'failed' ||
    worker.state === 'abandoned' ||
    task?.status === 'failed' ||
    dispatchCtx?.status === 'failed' ||
    dispatchCtx?.status === 'circuit_broken'
  ) {
    phase = 'failed'
  } else if (worker.state === 'stopped') {
    phase = 'stopped'
  } else if (hasPendingGate) {
    phase = 'awaiting-approval'
  } else if (hasPendingQuestion) {
    phase = 'awaiting-input'
  } else if (worker.state === 'starting') {
    phase = 'starting'
  }

  let deliveryViolation: string | null = null
  if (phase === 'completed' && action === 'modify') {
    try {
      const worktree = worker.worktree_id
        ? await runtime.showManagedWorktree(`id:${worker.worktree_id}`)
        : null
      deliveryViolation = worktree
        ? await verifyDesktopDispatchDeliveryPolicy(worktree.path, deliveryBaseline)
        : 'Delivery policy violation: missing worktree for local-worktree-only verification.'
    } catch {
      deliveryViolation =
        'Delivery policy violation: unable to inspect worktree for local-worktree-only verification.'
    }
    if (deliveryViolation) {
      phase = 'failed'
    }
  }

  const diffStats =
    phase === 'completed' && action === 'modify'
      ? await computeWorktreeDiffStats(runtime, worker.worktree_id)
      : null

  return {
    nativeDispatchId: worker.dispatch_id,
    taskId: task?.id ?? dispatchCtx?.task_id ?? '',
    runId: dispatchCtx?.run_id ?? '',
    worktreeId: worker.worktree_id,
    sessionId: dispatchCtx?.assignee_orca_session_id ?? null,
    ptyId: liveWorkerPtyId(runtime, db, worker),
    phase,
    stageLabel: worker.stage || null,
    summaryText: task?.result ?? null,
    diffStats,
    errorMessage:
      deliveryViolation ??
      (phase === 'failed' || phase === 'stopped'
        ? (worker.last_error ?? task?.result ?? null)
        : null)
  }
}
