import {
  isTerminalLedgerState,
  type LocalDispatchLedgerEntry,
  type LocalDispatchLedgerState,
  type LocalDispatchLedgerStore
} from './local-dispatch-ledger'
import {
  buildLocalDispatchWorkerSpec,
  mapLedgerStateToCloudActiveStatus,
  mapSnapshotPhaseToLedgerState,
  type LocalDispatchNativeExecutor,
  type LocalDispatchNativeWorkerSnapshot,
  type ReadyLocalDispatchRepository
} from './local-dispatch-executor-types'
import type {
  LocalDispatchProtocolClient,
  LocalDispatchTransportResponse
} from './local-dispatch-protocol-client'

export const HEARTBEAT_INTERVAL_MS = 10_000

export type EntryOpsContext = {
  projectFolderScope?: string
  ledger: LocalDispatchLedgerStore
  protocol: LocalDispatchProtocolClient
  executor: LocalDispatchNativeExecutor
  temporaryExecutor?: LocalDispatchNativeExecutor
  lastHeartbeatAtByDispatch: Map<string, number>
  contextTokensByDispatch?: Map<string, string>
  now: () => number
  stopAll: (reason: string, options?: { sendStopAck?: boolean; code?: string }) => Promise<boolean>
  heartbeatOtherActive?: (excludeDispatchId: string, signal: AbortSignal) => Promise<void>
  inFlightMaterializations?: Map<string, Promise<unknown>>
  getStopIntent?: () => { reason: string; code?: string; sendStopAck?: boolean } | null
}

export function executorForEntry(ctx: EntryOpsContext, entry: LocalDispatchLedgerEntry) {
  return entry.gitDelivery !== 'local-worktree-only'
    ? (ctx.temporaryExecutor ?? ctx.executor)
    : ctx.executor
}

export type EntrySyncResult =
  | { kind: 'ok' }
  | { kind: 'host-revoked'; code: string; message: string; explicitRevocation: boolean }
  | { kind: 'aborted' }

export async function patchLedgerFromNativeSnapshot(
  ctx: EntryOpsContext,
  entry: LocalDispatchLedgerEntry,
  snapshot: LocalDispatchNativeWorkerSnapshot,
  preserveTerminalState = false
): Promise<LocalDispatchLedgerEntry> {
  return (
    (await ctx.ledger.patch(entry.dispatchId, (current) => ({
      ...current,
      localState:
        preserveTerminalState &&
        (current.localState === 'cancelled' || current.localState === 'revoked')
          ? current.localState
          : mapSnapshotPhaseToLedgerState(snapshot.phase),
      nativeDispatchId: snapshot.nativeDispatchId,
      taskId: snapshot.taskId,
      runId: snapshot.runId,
      worktreeId: snapshot.worktreeId ?? current.worktreeId,
      sessionId: snapshot.sessionId ?? current.sessionId,
      stageLabel: snapshot.stageLabel ?? current.stageLabel,
      summaryText: snapshot.summaryText ?? current.summaryText,
      diffStats: snapshot.diffStats ?? current.diffStats,
      errorMessage: snapshot.errorMessage ?? current.errorMessage,
      updatedAt: new Date(ctx.now()).toISOString()
    }))) ?? entry
  )
}

export async function revokeSingleDispatchEntry(
  ctx: EntryOpsContext,
  entry: LocalDispatchLedgerEntry,
  code: string,
  signal: AbortSignal,
  sendStopAck = true
): Promise<boolean> {
  const executor = executorForEntry(ctx, entry)
  let stopped = true
  const reason = `Revoked by Project Assistant (${code})`
  if (entry.nativeDispatchId) {
    stopped = await executor.stopDispatch(entry.nativeDispatchId, reason).catch(() => false)
  } else if (executor.stopByDispatchId) {
    stopped = await executor.stopByDispatchId(entry.dispatchId, reason).catch(() => false)
  }
  const terminalState: LocalDispatchLedgerState = code === 'cancelled' ? 'cancelled' : 'revoked'
  let stopAcked = entry.stopAcked
  if (stopped && sendStopAck && !stopAcked && !signal.aborted) {
    const ackRes = await ctx.protocol.ackDispatchStop({
      dispatchId: entry.dispatchId,
      code,
      signal
    })
    if (ackRes.kind === 'ok' || ackRes.kind === 'dispatch-revoked') {
      stopAcked = true
    }
  }
  await ctx.ledger.patch(entry.dispatchId, (current) => ({
    ...current,
    localState: stopped ? terminalState : current.localState,
    revocationCode: code,
    stopAcked,
    cloudSettled: stopped && (stopAcked || !sendStopAck),
    updatedAt: new Date(ctx.now()).toISOString()
  }))
  ctx.lastHeartbeatAtByDispatch.delete(entry.dispatchId)
  return stopped
}

async function revokeUnknownDispatchId(
  ctx: EntryOpsContext,
  dispatchId: string,
  code: string,
  signal: AbortSignal
): Promise<void> {
  const stopped = await Promise.all(
    [ctx.executor, ctx.temporaryExecutor].map(
      (executor) =>
        executor
          ?.stopByDispatchId?.(dispatchId, `Revoked by Project Assistant (${code})`)
          .catch(() => false) ?? Promise.resolve(true)
    )
  )
  if (stopped.every(Boolean)) {
    await ctx.protocol.ackDispatchStop({ dispatchId, code, signal })
  }
}

export async function handleDispatchTransportRevocations<T>(
  ctx: EntryOpsContext,
  res: LocalDispatchTransportResponse<T>,
  entry: LocalDispatchLedgerEntry | null,
  signal: AbortSignal
): Promise<
  | { kind: 'continue' }
  | { kind: 'host-revoked'; code: string; message: string; explicitRevocation: boolean }
  | { kind: 'aborted' }
> {
  if (res.kind === 'aborted') {
    return { kind: 'aborted' }
  }
  if (res.kind === 'host-revoked') {
    await ctx.stopAll(res.message, { sendStopAck: true, code: res.code })
    return res
  }
  if (res.kind === 'dispatch-revoked') {
    const targets = res.dispatchIds.length > 0 ? res.dispatchIds : entry ? [entry.dispatchId] : []
    for (const id of targets) {
      const found = await ctx.ledger.get(id)
      await (found
        ? revokeSingleDispatchEntry(ctx, found, res.code, signal, true)
        : revokeUnknownDispatchId(ctx, id, res.code, signal))
    }
    return { kind: 'continue' }
  }
  if (res.kind === 'ok' && res.revokedDispatches.length > 0) {
    for (const revoked of res.revokedDispatches) {
      const found = await ctx.ledger.get(revoked.dispatchId)
      await (found
        ? revokeSingleDispatchEntry(ctx, found, revoked.code, signal, true)
        : revokeUnknownDispatchId(ctx, revoked.dispatchId, revoked.code, signal))
    }
  }
  return { kind: 'continue' }
}

export async function materializeNativeDispatchWorker(
  ctx: EntryOpsContext,
  entry: LocalDispatchLedgerEntry,
  readyRepositories: readonly ReadyLocalDispatchRepository[],
  signal: AbortSignal
): Promise<LocalDispatchLedgerEntry> {
  const executor = executorForEntry(ctx, entry)
  const existing = await executor.lookupByExternalKey(entry.externalDispatchKey, entry.action)
  if (existing) {
    return await patchLedgerFromNativeSnapshot(ctx, entry, existing)
  }

  await ctx.ledger.patch(entry.dispatchId, (current) => ({
    ...current,
    localState: 'materializing',
    updatedAt: new Date(ctx.now()).toISOString()
  }))

  let revokedDuringStart: string | null = null
  const heartbeatTimer = setInterval(() => {
    if (signal.aborted) {
      return
    }
    void (async () => {
      const hbRes = await ctx.protocol.heartbeatDispatch({
        dispatchId: entry.dispatchId,
        attemptId: entry.attemptId,
        claimEpoch: entry.claimEpoch,
        signal
      })
      if (hbRes.kind === 'ok') {
        ctx.lastHeartbeatAtByDispatch.set(entry.dispatchId, ctx.now())
      } else if (hbRes.kind === 'dispatch-revoked' || hbRes.kind === 'host-revoked') {
        revokedDuringStart = hbRes.code
      }
      if (ctx.heartbeatOtherActive) {
        await ctx.heartbeatOtherActive(entry.dispatchId, signal)
      }
    })().catch(() => {})
  }, HEARTBEAT_INTERVAL_MS)

  try {
    const withoutRepository = entry.gitDelivery !== 'local-worktree-only'
    const readyRepo = readyRepositories.find((r) => r.cloudRepositoryId === entry.repositoryId)
    if (!withoutRepository && !readyRepo?.localRepoId) {
      throw new Error('Target repository is not linked to a confirmed local Git repository.')
    }
    const startPromise = executor.startDispatch({
      dispatchId: entry.dispatchId,
      attemptId: entry.attemptId,
      externalDispatchKey: entry.externalDispatchKey,
      action: entry.action,
      executionPolicy: entry.executionPolicy,
      agent: entry.agent,
      ...(entry.gitDelivery === 'project-directory' && {
        projectFolder: {
          projectId: entry.projectId,
          projectName: entry.projectName,
          scope: ctx.projectFolderScope ?? entry.hostId
        }
      }),
      localRepoId: readyRepo?.localRepoId ?? null,
      hooksTrusted: readyRepo?.hooksTrusted ?? false,
      worktreeName: entry.worktreeName,
      branchName: entry.branchName,
      taskTitle: entry.taskTitle,
      taskPrompt: buildLocalDispatchWorkerSpec({
        temporaryWorkspace: entry.gitDelivery === 'temporary-directory',
        projectWorkspace: entry.gitDelivery === 'project-directory',
        action: entry.action,
        taskTitle: entry.taskTitle,
        taskPrompt: entry.taskPrompt
      }),
      contextToken: withoutRepository
        ? null
        : (ctx.contextTokensByDispatch?.get(entry.dispatchId) ?? null)
    })
    ctx.inFlightMaterializations?.set(entry.dispatchId, startPromise)
    const snapshot = await startPromise
    const updated = await patchLedgerFromNativeSnapshot(ctx, entry, snapshot)

    const stopIntent = ctx.getStopIntent?.() ?? null
    const latestRevocation =
      revokedDuringStart ??
      updated.revocationCode ??
      (stopIntent ? (stopIntent.code ?? 'host-revoked') : null)
    if (latestRevocation !== null) {
      const shouldAck =
        revokedDuringStart !== null ||
        updated.revocationCode !== null ||
        Boolean(stopIntent?.sendStopAck && stopIntent.code)
      await revokeSingleDispatchEntry(ctx, updated, latestRevocation, signal, shouldAck)
      return (await ctx.ledger.get(updated.dispatchId)) ?? updated
    }

    if (!isTerminalLedgerState(updated.localState) && !signal.aborted) {
      const progRes = await ctx.protocol.reportDispatchProgress({
        dispatchId: updated.dispatchId,
        attemptId: updated.attemptId,
        claimEpoch: updated.claimEpoch,
        status: mapLedgerStateToCloudActiveStatus(updated.localState),
        resolvedAgent: updated.agent,
        branchName: updated.branchName,
        worktreeName: withoutRepository ? null : updated.worktreeName,
        stageLabel: updated.stageLabel ?? 'Worker started',
        signal
      })
      if (progRes.kind === 'ok') {
        ctx.lastHeartbeatAtByDispatch.set(updated.dispatchId, ctx.now())
      } else {
        await handleDispatchTransportRevocations(ctx, progRes, updated, signal)
      }
    }
    return updated
  } catch (error) {
    const errMsg = (
      error instanceof Error ? error.message : 'Failed to start local Orca worker'
    ).slice(0, 1000)
    const failed =
      (await ctx.ledger.patch(entry.dispatchId, (current) => ({
        ...current,
        localState: 'failed',
        errorMessage: errMsg,
        updatedAt: new Date(ctx.now()).toISOString()
      }))) ?? entry
    if (!signal.aborted) {
      const failRes = await ctx.protocol.failDispatch({
        dispatchId: failed.dispatchId,
        attemptId: failed.attemptId,
        claimEpoch: failed.claimEpoch,
        errorMessage: errMsg,
        signal
      })
      if (failRes.kind === 'ok') {
        await ctx.ledger.patch(failed.dispatchId, (c) => ({ ...c, cloudSettled: true }))
      }
    }
    return failed
  } finally {
    ctx.inFlightMaterializations?.delete(entry.dispatchId)
    clearInterval(heartbeatTimer)
  }
}
