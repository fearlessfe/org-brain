import path from 'node:path'
import {
  reconcileDesktopHostProcessJournalsOnStartup,
  reconcileDesktopOrphanedRunProcess
} from './desktop-execution-host-process-journal'
import {
  postHostAction,
  trackBoundedSet,
  truncateHostText,
  type ActiveHostEntry,
  type DesktopControlCallResult,
  type DesktopRunRevokedEvent
} from './desktop-execution-host-protocol'
import { revocationStopEvidence } from './desktop-execution-host-revocation'
import type {
  DesktopExecutionHostCredentialStore,
  StoredHostCredential
} from './desktop-execution-host-store'

const FINAL_REVOCATION_ACK_TIMEOUT_MS = 5_000

export function revokedHostResult(
  entry: ActiveHostEntry,
  fallback?: string
): DesktopControlCallResult {
  return {
    kind: 'host-revoked',
    code: entry.revocationCode ?? 'host-revoked',
    message: entry.error ?? fallback ?? 'Execution host revoked'
  }
}

export async function ensureStartupProcessJournalReconciled(
  entry: ActiveHostEntry,
  credential: StoredHostCredential,
  runsDirectory: string
): Promise<void> {
  if (entry.startupReconciled) {
    return
  }
  const reconciled = await reconcileDesktopHostProcessJournalsOnStartup({
    runsDirectory,
    hostId: credential.hostId,
    activeRunId: entry.activeRun?.id ?? null
  })
  entry.startupReconciled = true
  for (const id of reconciled.stoppedRunIds) {
    trackBoundedSet(entry.pendingStoppedRunIds, id)
  }
  for (const id of reconciled.unstoppedRunIds) {
    entry.unstoppedOrphanRunIds.add(id)
  }
}

export async function revokeHostEntryState(input: {
  entry: ActiveHostEntry
  generation: number
  credential: StoredHostCredential
  credentials: DesktopExecutionHostCredentialStore
  runsDirectory: string
  isCurrent: (generation: number) => boolean
  isActiveEntry: (projectId: string, entry: ActiveHostEntry) => boolean
  code: string
  message: string
  clearCredential: boolean
  explicitRevocation: boolean
}): Promise<{ stopped: boolean }> {
  const { entry, credential, code, message } = input
  await ensureStartupProcessJournalReconciled(entry, credential, input.runsDirectory)
  const stoppedRunIds: string[] = []
  const active = entry.activeRun
  if (active) {
    try {
      await active.stop(message)
    } catch {
      entry.error = 'Could not stop the previous execution process tree.'
      return { stopped: false }
    }
    if (entry.activeRun === active) {
      entry.activeRun = null
    }
    stoppedRunIds.push(active.id)
  }
  for (const orphanId of entry.unstoppedOrphanRunIds) {
    const outcome = await reconcileDesktopOrphanedRunProcess(
      path.join(input.runsDirectory, credential.hostId, orphanId)
    )
    if (outcome.kind === 'failed-to-stop') {
      entry.error = 'Could not stop an orphaned execution process tree.'
      return { stopped: false }
    }
    entry.unstoppedOrphanRunIds.delete(orphanId)
    if (outcome.kind === 'stopped-now' || outcome.kind === 'already-stopped') {
      stoppedRunIds.push(orphanId)
    }
  }
  const ackCandidates = [...new Set([...stoppedRunIds, ...entry.pendingStoppedRunIds])]
  entry.pendingStoppedRunIds.clear()
  if (input.explicitRevocation && ackCandidates.length > 0) {
    const evidence = revocationStopEvidence(code)
    for (const runId of ackCandidates) {
      if (entry.ackedRevokedRunIds.has(runId)) {
        continue
      }
      trackBoundedSet(entry.ackedRevokedRunIds, runId)
      await postHostAction(
        credential,
        { kind: 'fail', runId, evidence },
        false,
        AbortSignal.timeout(FINAL_REVOCATION_ACK_TIMEOUT_MS)
      ).catch(() => undefined)
    }
  }
  if (input.isCurrent(input.generation) && input.isActiveEntry(entry.projectId, entry)) {
    if (entry.timer !== null) {
      clearTimeout(entry.timer)
      entry.timer = null
    }
    entry.controller.abort()
    entry.revoked = input.explicitRevocation
    entry.revocationCode = code
    entry.credential = null
    entry.hostId = null
    entry.status = 'error'
    entry.error = truncateHostText(message, 512)
  }
  if (input.explicitRevocation) {
    await input.credentials
      .tombstone({
        apiOrigin: credential.apiOrigin,
        subject: credential.subject,
        projectId: credential.projectId,
        revokedHostId: credential.hostId,
        code,
        message: truncateHostText(message, 512),
        revokedAt: new Date().toISOString()
      })
      .catch(() => {})
  } else if (input.clearCredential) {
    await input.credentials.remove(credential.subject, credential.projectId).catch(() => {})
  }
  return { stopped: true }
}

export async function revokeRunsOnHostEntry(input: {
  entry: ActiveHostEntry
  generation: number
  credential: StoredHostCredential
  credentials: DesktopExecutionHostCredentialStore
  runsDirectory: string
  runIds: readonly string[]
  code: string
  /** Per-run codes from the service; `code` is the fallback. */
  runCodes?: ReadonlyMap<string, string>
  message: string
  verifyHost: boolean
  isCurrent: (generation: number) => boolean
  isActiveEntry: (projectId: string, entry: ActiveHostEntry) => boolean
  onRunRevoked?: (event: DesktopRunRevokedEvent) => void
  onScheduleVerify: () => void
}): Promise<void> {
  const { entry, credential, code, message } = input
  const targetIds =
    input.runIds.length > 0 ? [...input.runIds] : entry.activeRun ? [entry.activeRun.id] : []
  const stopped: string[] = []
  for (const runId of targetIds) {
    trackBoundedSet(entry.revokedRunIds, runId)
    if (entry.activeRun?.id === runId) {
      const active = entry.activeRun
      try {
        await active.stop(message, { graceful: true })
      } catch {
        continue
      }
      if (entry.activeRun === active) {
        entry.activeRun = null
      }
      entry.pendingStoppedRunIds.delete(runId)
      entry.unstoppedOrphanRunIds.delete(runId)
      stopped.push(runId)
      continue
    }
    const journalOutcome = await reconcileDesktopOrphanedRunProcess(
      path.join(input.runsDirectory, credential.hostId, runId)
    )
    if (journalOutcome.kind === 'missing') {
      continue
    }
    if (journalOutcome.kind === 'failed-to-stop') {
      entry.unstoppedOrphanRunIds.add(runId)
      continue
    }
    entry.pendingStoppedRunIds.delete(runId)
    entry.unstoppedOrphanRunIds.delete(runId)
    stopped.push(runId)
  }
  if (targetIds.length > 0) {
    input.onRunRevoked?.({ projectId: entry.projectId, runIds: targetIds, code, message })
  }
  for (const runId of stopped) {
    if (entry.ackedRevokedRunIds.has(runId) || entry.revoked || entry.controller.signal.aborted) {
      continue
    }
    trackBoundedSet(entry.ackedRevokedRunIds, runId)
    const ackRes = await postHostAction(
      credential,
      {
        kind: 'fail',
        runId,
        evidence: revocationStopEvidence(input.runCodes?.get(runId) ?? code)
      },
      false,
      entry.controller.signal
    )
    if (ackRes.kind === 'host-revoked') {
      await revokeHostEntryState({
        entry,
        generation: input.generation,
        credential,
        credentials: input.credentials,
        runsDirectory: input.runsDirectory,
        isCurrent: input.isCurrent,
        isActiveEntry: input.isActiveEntry,
        code: ackRes.code,
        message: ackRes.message,
        clearCredential: ackRes.clearCredential,
        explicitRevocation: ackRes.explicitRevocation
      })
      return
    }
  }
  if (input.verifyHost && !entry.revoked && input.isCurrent(input.generation)) {
    input.onScheduleVerify()
  }
}
