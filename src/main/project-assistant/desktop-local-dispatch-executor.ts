import {
  deriveDispatchCoordinatorIdentity,
  type LocalDispatchNativeExecutor
} from '../../shared/project-assistant-host'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { grantWorkerContextToken } from '../runtime/orchestration/workers/launch/worker-context-mcp'
import { startWorker } from '../runtime/rpc/methods/orchestration/worker/worker-start-method'
import { stopWorkerAndHelpers } from '../runtime/rpc/methods/orchestration/worker/worker-stop'
import { createEphemeralDetachedCleanupSweeper } from '../runtime/rpc/methods/orchestration/worker/release/ephemeral-detached-worktree-cleanup'
import {
  captureDesktopDispatchDeliveryBaseline,
  type DesktopDispatchDeliveryBaseline
} from './desktop-local-dispatch-delivery'
import { projectNativeWorkerRow } from './desktop-local-dispatch-snapshot'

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
  const deliveryBaselines = new Map<string, DesktopDispatchDeliveryBaseline>()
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
    async lookupByExternalKey(externalDispatchKey, action) {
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
      return await projectNativeWorkerRow(
        runtime,
        db,
        worker,
        action,
        deliveryBaselines.get(worker.dispatch_id)
      )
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
      return await projectNativeWorkerRow(
        runtime,
        db,
        worker,
        action,
        deliveryBaselines.get(nativeDispatchId)
      )
    },
    async startDispatch(startInput) {
      ensureDbSubscription()
      const runtime = getRuntime()
      if (!runtime) {
        throw new Error('Local Orca runtime is not initialized')
      }
      if (!startInput.localRepoId) {
        throw new Error('A confirmed repository is required to create a worktree.')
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
      const deliveryBaseline =
        startInput.action === 'modify'
          ? await captureDesktopDispatchDeliveryBaseline(
              (await runtime.showRepo(startInput.localRepoId)).path
            )
          : undefined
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
        if (deliveryBaseline) {
          deliveryBaselines.set(byKey.dispatch_id, deliveryBaseline)
        }
        return await projectNativeWorkerRow(runtime, db, byKey, startInput.action, deliveryBaseline)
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
      if (deliveryBaseline) {
        deliveryBaselines.set(byId.dispatch_id, deliveryBaseline)
      }
      return await projectNativeWorkerRow(runtime, db, byId, startInput.action, deliveryBaseline)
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
