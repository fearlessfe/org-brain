import {
  deriveDispatchCoordinatorIdentity,
  type LocalDispatchDiffStatsLedger,
  type LocalDispatchNativeExecutor,
  type LocalDispatchNativeWorkerPhase,
  type LocalDispatchNativeWorkerSnapshot
} from '../../shared/project-assistant-host'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { WorkerDispatchRow } from '../runtime/orchestration/db/orchestration-records'
import { grantWorkerContextToken } from '../runtime/orchestration/workers/launch/worker-context-mcp'
import { startWorker } from '../runtime/rpc/methods/orchestration/worker/worker-start-method'
import { stopWorkerAndHelpers } from '../runtime/rpc/methods/orchestration/worker/worker-stop'
import { createEphemeralDetachedCleanupSweeper } from '../runtime/rpc/methods/orchestration/worker/release/ephemeral-detached-worktree-cleanup'
import { runTaskFolderGit } from '../runtime/workspaces/task-folder/task-folder-git'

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

async function projectNativeWorkerRow(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  worker: WorkerDispatchRow,
  action?: 'inspect' | 'modify'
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
    phase,
    stageLabel: worker.stage || null,
    summaryText: task?.result ?? null,
    diffStats,
    errorMessage:
      phase === 'failed' || phase === 'stopped' ? (worker.last_error ?? task?.result ?? null) : null
  }
}

async function stopSingleDesktopWorker(
  runtime: OrcaRuntimeService,
  nativeDispatchId: string
): Promise<boolean> {
  const receipt = await stopWorkerAndHelpers(runtime, nativeDispatchId, undefined)
  const primaryStopped =
    receipt.state === 'stopped' ||
    (receipt.alreadySettled &&
      (receipt.state === 'succeeded' ||
        receipt.state === 'failed' ||
        receipt.state === 'abandoned'))
  const helpersStopped =
    !receipt.helperStopError &&
    (receipt.helpers ?? []).every(
      (helper) => helper.outcome === 'stopped' || helper.outcome === 'already_finished'
    )
  return primaryStopped && helpersStopped
}

export function createDesktopLocalDispatchExecutor(
  getRuntime: () => OrcaRuntimeService | null | undefined,
  contextMcpEndpoint?: string | null
): LocalDispatchNativeExecutor {
  const listeners = new Set<(changedNativeDispatchIds?: ReadonlySet<string>) => void>()
  let attachedDb: OrchestrationDb | null = null
  let detachDbSubscription: (() => void) | null = null
  const sweepEphemeralCleanups = createEphemeralDetachedCleanupSweeper()

  function ensureDbSubscription(): void {
    const runtime = getRuntime()
    if (!runtime || listeners.size === 0) {
      return
    }
    const db = runtime.getOrchestrationDb()
    if (attachedDb === db && detachDbSubscription) {
      return
    }
    detachDbSubscription?.()
    attachedDb = db
    detachDbSubscription = db.crewChanges.subscribe((facets) => {
      for (const listener of listeners) {
        listener(facets.dispatchIds)
      }
    })
  }

  return {
    isAvailable() {
      return Boolean(getRuntime())
    },
    async lookupByExternalKey(externalDispatchKey) {
      ensureDbSubscription()
      const runtime = getRuntime()
      if (!runtime) {
        return null
      }
      const db = runtime.getOrchestrationDb()
      const worker = db.getWorkerDispatchByExternalKey(externalDispatchKey)
      if (!worker) {
        return null
      }
      return await projectNativeWorkerRow(runtime, db, worker)
    },
    async observeDispatch(nativeDispatchId, action) {
      ensureDbSubscription()
      const runtime = getRuntime()
      if (!runtime) {
        return null
      }
      const db = runtime.getOrchestrationDb()
      const worker = db.getWorkerDispatch(nativeDispatchId)
      if (!worker) {
        return null
      }
      return await projectNativeWorkerRow(runtime, db, worker, action)
    },
    async startDispatch(startInput) {
      ensureDbSubscription()
      const runtime = getRuntime()
      if (!runtime) {
        throw new Error('Local Orca runtime is not initialized')
      }
      const coordinator = deriveDispatchCoordinatorIdentity(
        startInput.dispatchId,
        startInput.attemptId
      )
      const orchestrationCaller = {
        address: coordinator.address,
        terminalHandle: null,
        paneKey: null,
        orcaSessionId: coordinator.orcaSessionId,
        sessionId: coordinator.orcaSessionId,
        workspaceId: ''
      }
      // In-memory, keyed by this Dispatch's key, so only its own worker session resolves the token.
      const { contextToken, externalDispatchKey } = startInput
      grantWorkerContextToken(externalDispatchKey, contextMcpEndpoint, contextToken)
      const receipt = await startWorker(
        {
          from: coordinator.address,
          repo: startInput.localRepoId,
          worktree: startInput.action === 'inspect' ? 'new-detached' : 'new-top-level',
          name: startInput.branchName ?? startInput.worktreeName,
          displayName: startInput.worktreeName,
          spec: startInput.taskPrompt,
          taskTitle: startInput.taskTitle,
          agent: startInput.agent,
          executionPolicy: startInput.executionPolicy,
          setup:
            startInput.action === 'inspect' ? 'skip' : startInput.hooksTrusted ? 'inherit' : 'skip',
          externalDispatchKey: startInput.externalDispatchKey
        },
        {
          runtime,
          orchestrationCaller
        }
      )
      const db = runtime.getOrchestrationDb()
      const byKey = db.getWorkerDispatchByExternalKey(startInput.externalDispatchKey)
      if (byKey) {
        return await projectNativeWorkerRow(runtime, db, byKey, startInput.action)
      }
      const receiptId =
        typeof receipt === 'object' &&
        receipt !== null &&
        'dispatchId' in receipt &&
        typeof receipt.dispatchId === 'string'
          ? receipt.dispatchId
          : null
      const byId = receiptId ? db.getWorkerDispatch(receiptId) : undefined
      if (!byId) {
        throw new Error('Local Orca worker start produced no durable dispatch record')
      }
      return await projectNativeWorkerRow(runtime, db, byId, startInput.action)
    },
    async stopDispatch(nativeDispatchId) {
      const runtime = getRuntime()
      if (!runtime) {
        return false
      }
      return stopSingleDesktopWorker(runtime, nativeDispatchId)
    },
    async stopByDispatchId(dispatchId) {
      const runtime = getRuntime()
      if (!runtime) {
        return false
      }
      const prefix = `project-assistant:${dispatchId}:`
      const upper = `project-assistant:${dispatchId};`
      const rows = runtime
        .getOrchestrationDb()
        .db.prepare(
          'SELECT dispatch_id FROM worker_dispatches WHERE external_dispatch_key >= ? AND external_dispatch_key < ?'
        )
        .all(prefix, upper)
      let allStopped = true
      for (const row of rows) {
        if (!(await stopSingleDesktopWorker(runtime, String(row.dispatch_id)))) {
          allStopped = false
        }
      }
      return allStopped
    },
    sweepPendingCleanups: () => sweepEphemeralCleanups(getRuntime(), 'project-assistant:'),
    subscribeChanges(listener) {
      listeners.add(listener)
      ensureDbSubscription()
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0 && detachDbSubscription) {
          detachDbSubscription()
          detachDbSubscription = null
          attachedDb = null
        }
      }
    }
  }
}
