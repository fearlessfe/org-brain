import {
  handleDispatchTransportRevocations,
  HEARTBEAT_INTERVAL_MS,
  materializeNativeDispatchWorker,
  revokeSingleDispatchEntry,
  type EntryOpsContext,
  type EntrySyncResult
} from './local-dispatch-entry-ops'
import {
  mapLedgerStateToCloudActiveStatus,
  mapSnapshotPhaseToLedgerState,
  type ReadyLocalDispatchRepository
} from './local-dispatch-executor-types'
import { isTerminalLedgerState, type LocalDispatchLedgerEntry } from './local-dispatch-ledger'

export async function stopSupersededAttemptWorker(
  ctx: EntryOpsContext,
  entry: LocalDispatchLedgerEntry,
  signal: AbortSignal
): Promise<boolean> {
  if (entry.revocationCode !== null && !entry.stopAcked) {
    return await revokeSingleDispatchEntry(ctx, entry, entry.revocationCode, signal, true)
  }
  const reason = 'Superseded by a newer local dispatch attempt'
  if (ctx.executor.stopByDispatchId) {
    return await ctx.executor.stopByDispatchId(entry.dispatchId, reason).catch(() => false)
  }
  if (!entry.nativeDispatchId) {
    return true
  }
  return await ctx.executor.stopDispatch(entry.nativeDispatchId, reason).catch(() => false)
}

export async function heartbeatOtherActiveDispatches(
  ctx: EntryOpsContext,
  excludeDispatchId: string,
  entries: readonly LocalDispatchLedgerEntry[],
  signal: AbortSignal
): Promise<void> {
  for (const activeEntry of entries) {
    if (
      signal.aborted ||
      activeEntry.dispatchId === excludeDispatchId ||
      !activeEntry.nativeDispatchId ||
      isTerminalLedgerState(activeEntry.localState) ||
      activeEntry.revocationCode !== null
    ) {
      continue
    }
    const lastHb = ctx.lastHeartbeatAtByDispatch.get(activeEntry.dispatchId) ?? 0
    if (ctx.now() - lastHb < HEARTBEAT_INTERVAL_MS) {
      continue
    }
    const hbRes = await ctx.protocol.heartbeatDispatch({
      dispatchId: activeEntry.dispatchId,
      attemptId: activeEntry.attemptId,
      claimEpoch: activeEntry.claimEpoch,
      signal
    })
    if (hbRes.kind === 'ok') {
      ctx.lastHeartbeatAtByDispatch.set(activeEntry.dispatchId, ctx.now())
    } else {
      await handleDispatchTransportRevocations(ctx, hbRes, activeEntry, signal)
    }
  }
}

export async function reconcileSingleDispatchEntry(
  ctx: EntryOpsContext,
  entry: LocalDispatchLedgerEntry,
  readyRepositories: readonly ReadyLocalDispatchRepository[],
  signal: AbortSignal
): Promise<EntrySyncResult> {
  if (entry.revocationCode !== null && !entry.stopAcked) {
    await revokeSingleDispatchEntry(ctx, entry, entry.revocationCode, signal, true)
    return { kind: 'ok' }
  }
  let current = entry
  const snapshot = current.nativeDispatchId
    ? await ctx.executor.observeDispatch(current.nativeDispatchId, current.action)
    : await ctx.executor.lookupByExternalKey(current.externalDispatchKey)
  if (snapshot) {
    const mapped = mapSnapshotPhaseToLedgerState(snapshot.phase)
    current =
      (await ctx.ledger.patch(current.dispatchId, (prev) => ({
        ...prev,
        localState:
          prev.localState === 'cancelled' || prev.localState === 'revoked'
            ? prev.localState
            : mapped,
        nativeDispatchId: snapshot.nativeDispatchId,
        taskId: snapshot.taskId,
        runId: snapshot.runId,
        worktreeId: snapshot.worktreeId ?? prev.worktreeId,
        sessionId: snapshot.sessionId ?? prev.sessionId,
        stageLabel: snapshot.stageLabel ?? prev.stageLabel,
        summaryText: snapshot.summaryText ?? prev.summaryText,
        diffStats: snapshot.diffStats ?? prev.diffStats,
        errorMessage: snapshot.errorMessage ?? prev.errorMessage,
        updatedAt: new Date(ctx.now()).toISOString()
      }))) ?? current
  }
  const reconcileState =
    current.localState === 'completed'
      ? 'completed'
      : current.localState === 'failed'
        ? 'failed'
        : mapLedgerStateToCloudActiveStatus(current.localState)
  const recRes = await ctx.protocol.reconcileDispatch({
    dispatchId: current.dispatchId,
    attemptId: current.attemptId,
    localState: reconcileState,
    resolvedAgent: current.agent,
    branchName: current.branchName,
    worktreeName: current.worktreeName,
    stageLabel: current.stageLabel,
    summary:
      reconcileState === 'completed' ? current.summaryText || 'Completed on local host.' : null,
    diffStats: reconcileState === 'completed' ? current.diffStats : null,
    errorMessage:
      reconcileState === 'failed'
        ? current.errorMessage || 'Local worker failed before completion.'
        : null,
    signal
  })
  const revCheck = await handleDispatchTransportRevocations(ctx, recRes, current, signal)
  if (revCheck.kind !== 'continue') {
    return revCheck
  }
  if (recRes.kind !== 'ok') {
    return { kind: 'ok' }
  }
  if (recRes.data.settled) {
    await ctx.ledger.patch(current.dispatchId, (prev) => ({
      ...prev,
      claimEpoch: recRes.data.claimEpoch || prev.claimEpoch,
      cloudSettled: true,
      updatedAt: new Date(ctx.now()).toISOString()
    }))
    ctx.lastHeartbeatAtByDispatch.delete(current.dispatchId)
    return { kind: 'ok' }
  }
  current =
    (await ctx.ledger.patch(current.dispatchId, (prev) => ({
      ...prev,
      claimEpoch: recRes.data.claimEpoch,
      updatedAt: new Date(ctx.now()).toISOString()
    }))) ?? current
  if (recRes.data.contextToken) {
    ctx.contextTokensByDispatch?.set(current.dispatchId, recRes.data.contextToken)
  }
  ctx.lastHeartbeatAtByDispatch.set(current.dispatchId, ctx.now())
  if (!snapshot && !current.nativeDispatchId) {
    await materializeNativeDispatchWorker(ctx, current, readyRepositories, signal)
  }
  return { kind: 'ok' }
}

export async function syncActiveDispatchEntry(
  ctx: EntryOpsContext,
  entry: LocalDispatchLedgerEntry,
  readyRepositories: readonly ReadyLocalDispatchRepository[],
  signal: AbortSignal
): Promise<EntrySyncResult> {
  if (entry.revocationCode !== null) {
    if (!entry.stopAcked) {
      await revokeSingleDispatchEntry(ctx, entry, entry.revocationCode, signal, true)
    }
    return { kind: 'ok' }
  }
  let current = entry
  if (!current.nativeDispatchId && !isTerminalLedgerState(current.localState)) {
    current = await materializeNativeDispatchWorker(ctx, current, readyRepositories, signal)
  }
  const previousState = current.localState
  const previousStage = current.stageLabel
  if (current.nativeDispatchId && !isTerminalLedgerState(current.localState)) {
    const snapshot = await ctx.executor.observeDispatch(current.nativeDispatchId, current.action)
    if (snapshot) {
      current =
        (await ctx.ledger.patch(current.dispatchId, (prev) => ({
          ...prev,
          localState: mapSnapshotPhaseToLedgerState(snapshot.phase),
          worktreeId: snapshot.worktreeId ?? prev.worktreeId,
          sessionId: snapshot.sessionId ?? prev.sessionId,
          stageLabel: snapshot.stageLabel ?? prev.stageLabel,
          summaryText: snapshot.summaryText ?? prev.summaryText,
          diffStats: snapshot.diffStats ?? prev.diffStats,
          errorMessage: snapshot.errorMessage ?? prev.errorMessage,
          updatedAt: new Date(ctx.now()).toISOString()
        }))) ?? current
    }
  }
  if (
    (current.localState === 'completed' || current.localState === 'failed') &&
    !current.cloudSettled
  ) {
    const settleRes =
      current.localState === 'completed'
        ? await ctx.protocol.completeDispatch({
            dispatchId: current.dispatchId,
            attemptId: current.attemptId,
            claimEpoch: current.claimEpoch,
            summary: current.summaryText || 'Completed on local host.',
            branchName: current.branchName,
            worktreeName: current.worktreeName,
            diffStats: current.diffStats,
            signal
          })
        : await ctx.protocol.failDispatch({
            dispatchId: current.dispatchId,
            attemptId: current.attemptId,
            claimEpoch: current.claimEpoch,
            errorMessage: current.errorMessage || 'Local worker exited with an error.',
            signal
          })
    if (settleRes.kind === 'attempt-conflict') {
      return await reconcileSingleDispatchEntry(ctx, current, readyRepositories, signal)
    }
    const revCheck = await handleDispatchTransportRevocations(ctx, settleRes, current, signal)
    if (revCheck.kind !== 'continue') {
      return revCheck
    }
    if (settleRes.kind === 'ok') {
      await ctx.ledger.patch(current.dispatchId, (prev) => ({
        ...prev,
        cloudSettled: true,
        updatedAt: new Date(ctx.now()).toISOString()
      }))
      ctx.lastHeartbeatAtByDispatch.delete(current.dispatchId)
    }
    return { kind: 'ok' }
  }
  if (!isTerminalLedgerState(current.localState)) {
    const stateChanged =
      current.localState !== previousState || current.stageLabel !== previousStage
    const lastHb = ctx.lastHeartbeatAtByDispatch.get(current.dispatchId) ?? 0
    if (stateChanged || ctx.now() - lastHb >= HEARTBEAT_INTERVAL_MS) {
      const liveRes = stateChanged
        ? await ctx.protocol.reportDispatchProgress({
            dispatchId: current.dispatchId,
            attemptId: current.attemptId,
            claimEpoch: current.claimEpoch,
            status: mapLedgerStateToCloudActiveStatus(current.localState),
            resolvedAgent: current.agent,
            branchName: current.branchName,
            worktreeName: current.worktreeName,
            stageLabel: current.stageLabel,
            signal
          })
        : await ctx.protocol.heartbeatDispatch({
            dispatchId: current.dispatchId,
            attemptId: current.attemptId,
            claimEpoch: current.claimEpoch,
            signal
          })
      if (liveRes.kind === 'attempt-conflict') {
        return await reconcileSingleDispatchEntry(ctx, current, readyRepositories, signal)
      }
      const revCheck = await handleDispatchTransportRevocations(ctx, liveRes, current, signal)
      if (revCheck.kind !== 'continue') {
        return revCheck
      }
      if (liveRes.kind === 'ok') {
        ctx.lastHeartbeatAtByDispatch.set(current.dispatchId, ctx.now())
      }
    }
  }
  return { kind: 'ok' }
}
