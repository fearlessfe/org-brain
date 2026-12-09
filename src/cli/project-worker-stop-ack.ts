import { join } from 'node:path'
import type { z } from 'zod'
import type { workerConnection } from './project-worker-journal'
import { reconcileOrphanedRunProcess } from './project-worker-process-journal'
import { revocationStopEvidence, revokedRunCodes } from './project-worker-revocation'
import type { ActiveWorkerRun } from './project-worker-run'
import {
  type HostRevoked,
  postWorkerControl,
  RunRevoked,
  trackBoundedId
} from './project-worker-transport'

export { revocationStopEvidence, revokedRunCodes }

const FINAL_REVOCATION_ACK_TIMEOUT_MS = 5_000

/** Stops revoked runs (in memory or persisted journal), then acks only runs confirmed stopped by this host. */
export function createRevocationStopper(input: {
  root: string
  connection: z.infer<typeof workerConnection>
  activeRuns: Map<string, ActiveWorkerRun>
  revokedRuns: Set<string>
  ackedRevokedRuns: Set<string>
  pendingStoppedRuns?: Set<string>
  unstoppedOrphanRuns?: Set<string>
  terminationGraceMs?: number
  signal: AbortSignal
  fetchImpl: typeof fetch
}) {
  async function stopRun(runId: string, reason: string): Promise<boolean> {
    trackBoundedId(input.revokedRuns, runId)
    const run = input.activeRuns.get(runId)
    if (run) {
      try {
        await run.stop(reason)
      } catch {
        // Retain in activeRuns until the entire process tree is confirmed dead.
        return false
      }
      if (input.activeRuns.get(runId) === run) {
        input.activeRuns.delete(runId)
      }
      input.pendingStoppedRuns?.delete(runId)
      input.unstoppedOrphanRuns?.delete(runId)
      return true
    }

    const journalOutcome = await reconcileOrphanedRunProcess(
      join(input.root, input.connection.hostId, runId),
      input.terminationGraceMs
    )
    if (journalOutcome.kind === 'missing') {
      return false
    }
    if (journalOutcome.kind === 'failed-to-stop') {
      input.unstoppedOrphanRuns?.add(runId)
      return false
    }
    input.pendingStoppedRuns?.delete(runId)
    input.unstoppedOrphanRuns?.delete(runId)
    return true
  }

  async function ack(runId: string, evidence: string): Promise<void> {
    if (input.ackedRevokedRuns.has(runId)) {
      return
    }
    trackBoundedId(input.ackedRevokedRuns, runId)
    try {
      await postWorkerControl(
        input.connection,
        { kind: 'fail', runId, evidence },
        input.signal,
        input.fetchImpl
      )
    } catch (error) {
      if (!(error instanceof RunRevoked)) {
        throw error
      }
    }
  }

  return async function handleRevocationLists(
    revokedIds: readonly string[],
    reason: string,
    payload?: unknown,
    fallbackCode = 'run-revoked'
  ) {
    const codes = revokedRunCodes(payload)
    for (const id of revokedIds) {
      if (await stopRun(id, reason)) {
        await ack(id, revocationStopEvidence(codes.get(id) ?? fallbackCode))
      }
    }
  }
}

export async function stopAllActiveWorkerRuns(input: {
  root: string
  hostId: string
  activeRuns: Map<string, ActiveWorkerRun>
  unstoppedOrphanRuns: Set<string>
  reason: string
  terminationGraceMs?: number
}): Promise<{ stoppedIds: string[]; failure: Error | null }> {
  const entries = [...input.activeRuns.entries()]
  const stoppedIds: string[] = []
  let failure: Error | null = null
  const results = await Promise.allSettled(
    entries.map(async ([runId, run]) => {
      await run.stop(input.reason)
      if (input.activeRuns.get(runId) === run) {
        input.activeRuns.delete(runId)
      }
      return runId
    })
  )
  for (const result of results) {
    if (result.status === 'fulfilled') {
      stoppedIds.push(result.value)
    } else {
      failure ??=
        result.reason instanceof Error
          ? result.reason
          : new Error('Could not stop the previous execution process tree.')
    }
  }
  for (const orphanRunId of input.unstoppedOrphanRuns) {
    const outcome = await reconcileOrphanedRunProcess(
      join(input.root, input.hostId, orphanRunId),
      input.terminationGraceMs
    )
    if (outcome.kind === 'stopped-now' || outcome.kind === 'already-stopped') {
      input.unstoppedOrphanRuns.delete(orphanRunId)
      stoppedIds.push(orphanRunId)
    } else if (outcome.kind === 'failed-to-stop') {
      failure ??= new Error('Could not stop an orphaned execution process tree.')
    }
  }
  return { stoppedIds, failure }
}

/** Stops all runs, sends best-effort final `fail` stop-acks for confirmed-stopped runs, and surfaces any cleanup failure. */
export async function shutdownRevokedWorkerHost(input: {
  root: string
  connection: z.infer<typeof workerConnection>
  activeRuns: Map<string, ActiveWorkerRun>
  pendingStoppedRuns: Set<string>
  unstoppedOrphanRuns: Set<string>
  ackedRevokedRuns: Set<string>
  error: HostRevoked
  stop: AbortController
  terminationGraceMs?: number
  fetchImpl: typeof fetch
}): Promise<void> {
  const { stoppedIds, failure } = await stopAllActiveWorkerRuns({
    root: input.root,
    hostId: input.connection.hostId,
    activeRuns: input.activeRuns,
    unstoppedOrphanRuns: input.unstoppedOrphanRuns,
    reason: input.error.message,
    terminationGraceMs: input.terminationGraceMs
  })
  const ackCandidates = [...new Set([...stoppedIds, ...input.pendingStoppedRuns])]
  input.pendingStoppedRuns.clear()
  if (input.error.explicitRevocation && ackCandidates.length > 0) {
    const evidence = revocationStopEvidence(input.error.code)
    for (const runId of ackCandidates) {
      if (input.ackedRevokedRuns.has(runId)) {
        continue
      }
      trackBoundedId(input.ackedRevokedRuns, runId)
      try {
        await postWorkerControl(
          input.connection,
          { kind: 'fail', runId, evidence },
          AbortSignal.timeout(FINAL_REVOCATION_ACK_TIMEOUT_MS),
          input.fetchImpl
        )
      } catch {
        // Final stop-ack on host revocation is best-effort.
      }
    }
  }
  if (failure) {
    throw failure
  }
  process.stderr.write(`${input.error.message}\n`)
  input.stop.abort()
}
