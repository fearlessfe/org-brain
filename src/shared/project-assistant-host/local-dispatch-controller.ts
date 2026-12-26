import {
  executorForEntry,
  handleDispatchTransportRevocations,
  materializeNativeDispatchWorker,
  revokeSingleDispatchEntry,
  type EntryOpsContext
} from './local-dispatch-entry-ops'
import {
  heartbeatOtherActiveDispatches,
  reconcileSingleDispatchEntry,
  stopSupersededAttemptWorker,
  syncActiveDispatchEntry
} from './local-dispatch-entry-sync'
import type {
  LocalDispatchNativeExecutor,
  ReadyLocalDispatchRepository
} from './local-dispatch-executor-types'
import {
  buildReceivedLedgerEntry,
  isTerminalLedgerState,
  type LocalDispatchLedgerEntry,
  type LocalDispatchLedgerStore
} from './local-dispatch-ledger'
import {
  buildExternalDispatchKey,
  buildLocalDispatchBranchName,
  buildLocalDispatchWorktreeName
} from './local-dispatch-naming'
import type {
  ClaimedLocalDispatchPayload,
  LocalDispatchProtocolClient
} from './local-dispatch-protocol-client'

export type LocalDispatchHostController = {
  hasActiveDispatches(): Promise<boolean>
  runCycle(input: {
    agents: string[]
    readyRepositories: readonly ReadyLocalDispatchRepository[]
    signal: AbortSignal
  }): Promise<
    | { kind: 'ok'; activeCount: number }
    | { kind: 'host-revoked'; code: string; message: string; explicitRevocation: boolean }
    | { kind: 'retry-error'; message: string; activeCount: number }
    | { kind: 'aborted' }
  >
  stopAll(reason: string, options?: { sendStopAck?: boolean; code?: string }): Promise<boolean>
  dispose(): void
}

export function createLocalDispatchHostController(input: {
  projectId: string
  hostId: string
  hostKind?: 'desktop' | 'cli'
  projectFolderScope?: string
  ledger: LocalDispatchLedgerStore
  protocol: LocalDispatchProtocolClient
  executor: LocalDispatchNativeExecutor
  temporaryExecutor?: LocalDispatchNativeExecutor
  onWake?: () => void
}): LocalDispatchHostController {
  const hostKind = input.hostKind ?? 'desktop'
  let startupReconciled = false
  let protocolUnsupported = false
  let disposed = false
  let runningSync: Promise<void> | null = null
  let activeStopIntent: { reason: string; code?: string; sendStopAck?: boolean } | null = null
  const inFlightMaterializations = new Map<string, Promise<unknown>>()
  const lastHeartbeatAtByDispatch = new Map<string, number>()
  const contextTokensByDispatch = new Map<string, string>()

  const executors = input.temporaryExecutor
    ? [input.executor, input.temporaryExecutor]
    : [input.executor]
  const subscriptions = executors.map((executor) =>
    executor.subscribeChanges(() => {
      if (!disposed) {
        input.onWake?.()
      }
    })
  )

  async function listActiveEntries(): Promise<LocalDispatchLedgerEntry[]> {
    const all = await input.ledger.readAll()
    return all.filter(
      (entry) =>
        entry.hostId === input.hostId &&
        (!isTerminalLedgerState(entry.localState) ||
          !entry.cloudSettled ||
          (entry.revocationCode !== null && !entry.stopAcked))
    )
  }

  const ctx: EntryOpsContext = {
    projectFolderScope: input.projectFolderScope,
    ledger: input.ledger,
    protocol: input.protocol,
    executor: input.executor,
    temporaryExecutor: input.temporaryExecutor,
    lastHeartbeatAtByDispatch,
    contextTokensByDispatch,
    now: Date.now,
    stopAll: (reason, options) => stopAll(reason, options),
    heartbeatOtherActive: async (excludeDispatchId, signal) =>
      heartbeatOtherActiveDispatches(ctx, excludeDispatchId, await listActiveEntries(), signal),
    inFlightMaterializations,
    getStopIntent: () => activeStopIntent
  }

  async function acceptClaimedDispatch(
    claimed: ClaimedLocalDispatchPayload,
    readyRepositories: readonly ReadyLocalDispatchRepository[],
    signal: AbortSignal
  ): Promise<void> {
    const existing = await input.ledger.get(claimed.dispatchId)
    if (claimed.contextToken) {
      contextTokensByDispatch.set(claimed.dispatchId, claimed.contextToken)
    }
    if (existing && existing.attemptId === claimed.attemptId) {
      await syncActiveDispatchEntry(ctx, existing, readyRepositories, signal)
      return
    }
    if (existing && !(await stopSupersededAttemptWorker(ctx, existing, signal))) {
      return
    }
    const worktreeName = buildLocalDispatchWorktreeName(claimed.dispatchId, claimed.attemptNumber)
    const branchName =
      claimed.action === 'modify' && claimed.gitDelivery === 'local-worktree-only'
        ? buildLocalDispatchBranchName(claimed.dispatchId, claimed.attemptNumber)
        : null
    const created = await input.ledger.upsert(
      buildReceivedLedgerEntry({
        claimed,
        projectId: input.projectId,
        hostId: input.hostId,
        externalDispatchKey: buildExternalDispatchKey(claimed.dispatchId, claimed.attemptId),
        worktreeName,
        branchName,
        updatedAt: new Date().toISOString()
      })
    )
    lastHeartbeatAtByDispatch.set(created.dispatchId, Date.now())
    const started = await materializeNativeDispatchWorker(ctx, created, readyRepositories, signal)
    if (isTerminalLedgerState(started.localState) && !started.cloudSettled) {
      await syncActiveDispatchEntry(ctx, started, readyRepositories, signal)
    }
  }

  async function stopAll(
    reason: string,
    options?: { sendStopAck?: boolean; code?: string }
  ): Promise<boolean> {
    activeStopIntent = { reason, code: options?.code, sendStopAck: options?.sendStopAck }
    const entries = await listActiveEntries()
    let allStopped = true
    const dummySignal = new AbortController().signal
    for (const entry of entries) {
      const pendingStart = inFlightMaterializations.get(entry.dispatchId)
      if (pendingStart) {
        if (options?.code) {
          await input.ledger.patch(entry.dispatchId, (current) => ({
            ...current,
            revocationCode: current.revocationCode ?? options.code ?? null,
            stopAcked: false,
            cloudSettled: false,
            updatedAt: new Date().toISOString()
          }))
        }
        await pendingStart.catch(() => {})
      }
      const latest = (await input.ledger.get(entry.dispatchId)) ?? entry
      if (options?.sendStopAck && options.code) {
        if (!latest.stopAcked || !isTerminalLedgerState(latest.localState)) {
          const ok = await revokeSingleDispatchEntry(ctx, latest, options.code, dummySignal, true)
          if (!ok) {
            allStopped = false
          }
        }
      } else if (latest.nativeDispatchId && !isTerminalLedgerState(latest.localState)) {
        const ok = await executorForEntry(ctx, latest)
          .stopDispatch(latest.nativeDispatchId, reason)
          .catch(() => false)
        if (!ok) {
          allStopped = false
        }
      }
    }
    return allStopped
  }

  return {
    hasActiveDispatches: async () => (await listActiveEntries()).length > 0,
    async runCycle(cycleInput) {
      if (disposed || cycleInput.signal.aborted) {
        return { kind: 'aborted' }
      }
      if (!input.executor.isAvailable() || protocolUnsupported) {
        return { kind: 'ok', activeCount: 0 }
      }
      if (runningSync) {
        await runningSync.catch(() => {})
      }
      let outcome: Awaited<ReturnType<LocalDispatchHostController['runCycle']>> = {
        kind: 'ok',
        activeCount: 0
      }
      const task = (async () => {
        for (const executor of executors) {
          await executor.sweepPendingCleanups?.().catch(() => {})
        }
        if (!startupReconciled) {
          for (const entry of await listActiveEntries()) {
            const rec = await reconcileSingleDispatchEntry(
              ctx,
              entry,
              cycleInput.readyRepositories,
              cycleInput.signal
            )
            if (rec.kind !== 'ok') {
              outcome = rec
              return
            }
          }
          startupReconciled = true
        }
        for (const entry of await listActiveEntries()) {
          const synced = await syncActiveDispatchEntry(
            ctx,
            entry,
            cycleInput.readyRepositories,
            cycleInput.signal
          )
          if (synced.kind !== 'ok') {
            outcome = synced
            return
          }
        }
        const liveForPoll = (await listActiveEntries())
          .filter((e) => !isTerminalLedgerState(e.localState))
          .map((e) => e.dispatchId)
        const readyIds = cycleInput.readyRepositories
          .filter((r) => Boolean(r.localRepoId))
          .map((r) => r.cloudRepositoryId)
        // CLI plan tasks can also run in the paired folder without a mapped repository.
        const canRunPlans = hostKind === 'cli' || readyIds.length > 0
        const pollRes = await input.protocol.pollDispatches({
          capabilities: {
            agents: canRunPlans ? cycleInput.agents : [],
            ...((hostKind === 'cli' || input.temporaryExecutor?.isAvailable()) && {
              ...(input.projectId !== input.hostId && { projectWorkspace: true as const }),
              temporaryWorkspaceAgents: cycleInput.agents.filter(
                (agent) => agent === 'codex' || agent === 'claude' || agent === 'kimi'
              )
            }),
            checkedAt: new Date().toISOString(),
            ...(canRunPlans ? { rework: true } : {}),
            hostKind,
            dispatchProtocolV2: true,
            readyRepositoryIds: readyIds.slice(0, 100)
          },
          activeDispatchIds: liveForPoll,
          signal: cycleInput.signal
        })
        if (pollRes.kind === 'unsupported') {
          protocolUnsupported = true
          outcome = { kind: 'ok', activeCount: liveForPoll.length }
          return
        }
        if (pollRes.kind === 'retry-error') {
          outcome = { ...pollRes, activeCount: liveForPoll.length }
          return
        }
        const revCheck = await handleDispatchTransportRevocations(
          ctx,
          pollRes,
          null,
          cycleInput.signal
        )
        if (revCheck.kind !== 'continue') {
          outcome = revCheck
          return
        }
        if (pollRes.kind === 'ok' && pollRes.data.dispatch) {
          await acceptClaimedDispatch(
            pollRes.data.dispatch,
            cycleInput.readyRepositories,
            cycleInput.signal
          )
        }
        outcome = { kind: 'ok', activeCount: (await listActiveEntries()).length }
      })()
      runningSync = task
      try {
        await task
      } finally {
        if (runningSync === task) {
          runningSync = null
        }
      }
      return outcome
    },
    stopAll,
    dispose() {
      disposed = true
      for (const unsubscribe of subscriptions) {
        unsubscribe()
      }
    }
  }
}
