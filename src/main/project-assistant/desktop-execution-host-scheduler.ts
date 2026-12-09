import {
  ensureStartupProcessJournalReconciled,
  executeExecutionJobStep,
  extractPolledExecutionJob,
  revokedHostResult,
  revokeHostEntryState,
  revokeRunsOnHostEntry
} from './desktop-execution-host-jobs'
import {
  buildPollBody,
  liveRunIds,
  postHostAction,
  truncateHostText,
  type ActiveHostEntry,
  type DesktopControlCallResult,
  type DesktopRunRevokedEvent,
  type PostResult,
  type ProbedExecutionTools
} from './desktop-execution-host-protocol'
import { revokedRunCodes, type DesktopHostControlKind } from './desktop-execution-host-revocation'
import type {
  DesktopExecutionHostCredentialStore,
  StoredHostCredential
} from './desktop-execution-host-store'
import type {
  ReadyWorkspaceRepository,
  WorkspaceProjectScope
} from './workspace-local-project-sync'

export function createDesktopHostScheduler(input: {
  credentials: DesktopExecutionHostCredentialStore
  normalizedApiOrigin: string
  runsDirectory: string
  getTools: () => Promise<ProbedExecutionTools>
  getReadyRepositories(scope: WorkspaceProjectScope): Promise<ReadyWorkspaceRepository[]>
  pollIntervalMs: number
  activePollIntervalMs: number
  errorRetryMs: number
  isCurrent: (generation: number) => boolean
  isActiveEntry: (projectId: string, entry: ActiveHostEntry) => boolean
  onRunRevoked?: (event: DesktopRunRevokedEvent) => void
}) {
  function schedule(entry: ActiveHostEntry, generation: number, delayMs: number): void {
    if (
      !input.isCurrent(generation) ||
      entry.controller.signal.aborted ||
      entry.revoked ||
      !entry.credential
    ) {
      return
    }
    if (entry.timer !== null) {
      clearTimeout(entry.timer)
    }
    entry.timer = setTimeout(() => {
      entry.timer = null
      void runPollCycle(entry, generation).catch(() => {})
    }, delayMs)
    entry.timer.unref?.()
  }

  const ctxFor = (
    entry: ActiveHostEntry,
    generation: number,
    credential: StoredHostCredential
  ) => ({
    entry,
    generation,
    credential,
    credentials: input.credentials,
    runsDirectory: input.runsDirectory,
    isCurrent: input.isCurrent,
    isActiveEntry: input.isActiveEntry,
    onRunRevoked: input.onRunRevoked,
    onScheduleVerify: () => schedule(entry, generation, 0)
  })

  async function handleFailureOrRevocation(
    entry: ActiveHostEntry,
    generation: number,
    credential: StoredHostCredential,
    res: Exclude<PostResult, { kind: 'ok' }>,
    isPoll: boolean
  ): Promise<DesktopControlCallResult> {
    if (res.kind === 'aborted' || !input.isCurrent(generation) || entry.controller.signal.aborted) {
      return { kind: 'aborted' }
    }
    if (res.kind === 'host-revoked') {
      const outcome = await revokeHostEntryState({
        ...ctxFor(entry, generation, credential),
        code: res.code,
        message: res.message,
        clearCredential: res.clearCredential,
        explicitRevocation: res.explicitRevocation
      })
      if (!outcome.stopped) {
        schedule(entry, generation, input.activePollIntervalMs)
        return {
          kind: 'retry-error',
          message: entry.error ?? 'Could not stop the previous execution process tree.'
        }
      }
      return { kind: 'host-revoked', code: res.code, message: res.message }
    }
    if (res.kind === 'run-revoked') {
      await revokeRunsOnHostEntry({
        ...ctxFor(entry, generation, credential),
        runIds: res.runIds,
        code: res.code,
        message: res.message,
        verifyHost: res.verifyHost
      })
      return entry.revoked
        ? revokedHostResult(entry, res.message)
        : { kind: 'run-revoked', code: res.code, message: res.message, runIds: res.runIds }
    }
    if (res.kind === 'retry-legacy') {
      if (entry.protocolTier < 2) {
        entry.protocolTier = entry.protocolTier === 0 ? 1 : 2
      }
      if (isPoll) {
        schedule(entry, generation, 0)
      }
      return { kind: 'retry-error', message: 'Retrying with legacy capabilities' }
    }
    if (isPoll) {
      entry.error = res.message
      schedule(entry, generation, input.errorRetryMs)
    }
    return res
  }

  async function finalizeOkRevocations(
    entry: ActiveHostEntry,
    generation: number,
    credential: StoredHostCredential,
    revokedIds: readonly string[],
    payload: unknown
  ): Promise<DesktopControlCallResult | null> {
    if (revokedIds.length === 0) {
      return null
    }
    await revokeRunsOnHostEntry({
      ...ctxFor(entry, generation, credential),
      runIds: revokedIds,
      code: 'run-revoked',
      runCodes: revokedRunCodes(payload),
      message: 'Execution run revoked before completion.',
      verifyHost: false
    })
    return entry.revoked ? revokedHostResult(entry) : null
  }

  async function runPollCycle(
    entry: ActiveHostEntry,
    generation: number
  ): Promise<DesktopControlCallResult> {
    if (
      !input.isCurrent(generation) ||
      entry.controller.signal.aborted ||
      entry.revoked ||
      !entry.credential
    ) {
      return entry.revoked ? revokedHostResult(entry) : { kind: 'aborted' }
    }
    if (entry.polling) {
      entry.rescheduleImmediate = true
      return {
        kind: 'ok',
        payload: null,
        heartbeatAt: entry.lastHeartbeatAt ?? new Date().toISOString(),
        revokedRunIds: []
      }
    }
    if (entry.timer !== null) {
      clearTimeout(entry.timer)
      entry.timer = null
    }
    entry.polling = true
    entry.rescheduleImmediate = false
    try {
      const credential = entry.credential
      const [tools, readyRepos] = await Promise.all([
        input.getTools(),
        input.getReadyRepositories({
          apiOrigin: input.normalizedApiOrigin,
          subject: credential.subject,
          cloudProjectId: credential.projectId
        }),
        ensureStartupProcessJournalReconciled(entry, credential, input.runsDirectory)
      ])
      if (!input.isCurrent(generation) || entry.controller.signal.aborted || entry.revoked) {
        return { kind: 'aborted' }
      }
      const pollBody = buildPollBody({
        workerId: credential.workerId,
        tools,
        readyRepositoryIds: readyRepos.map((repo) => repo.cloudRepositoryId),
        protocolTier: entry.protocolTier,
        activeRunIds: liveRunIds(entry)
      })
      const body: Record<string, unknown> & { kind: DesktopHostControlKind } = {
        ...pollBody,
        kind: 'poll'
      }
      const pollRes = await postHostAction(
        credential,
        body,
        entry.protocolTier < 2,
        entry.controller.signal
      )
      if (pollRes.kind !== 'ok') {
        return await handleFailureOrRevocation(entry, generation, credential, pollRes, true)
      }
      const revokedResult = await finalizeOkRevocations(
        entry,
        generation,
        credential,
        pollRes.revokedRunIds,
        pollRes.payload
      )
      if (revokedResult) {
        return revokedResult
      }
      entry.status = 'ready'
      entry.lastHeartbeatAt = pollRes.heartbeatAt
      entry.error = null
      const { job: effectiveJob } = extractPolledExecutionJob(pollRes.payload, entry.revokedRunIds)
      if (entry.activeRun && entry.activeRun.id !== effectiveJob?.runId) {
        const previous = entry.activeRun
        await previous.stop('Run superseded or retired by project service.')
        if (entry.activeRun === previous) {
          entry.activeRun = null
        }
      } else if (entry.activeRun) {
        await entry.activeRun.check()
        if (entry.activeRun.isTreeStopped() && entry.activeRun.id !== effectiveJob?.runId) {
          entry.activeRun = null
        }
      }
      if (effectiveJob) {
        await executeExecutionJobStep({
          entry,
          credential,
          runsDirectory: input.runsDirectory,
          job: effectiveJob,
          readyRepos,
          onFailureOrRevocation: async (res) => {
            await handleFailureOrRevocation(entry, generation, credential, res, false)
          },
          onRevokedRuns: (revokedIds, message) =>
            revokeRunsOnHostEntry({
              ...ctxFor(entry, generation, credential),
              runIds: revokedIds,
              code: 'run-revoked',
              message,
              verifyHost: false
            })
        })
      }
      if (!entry.revoked && !entry.controller.signal.aborted && input.isCurrent(generation)) {
        const nextDelay = entry.rescheduleImmediate
          ? 0
          : effectiveJob || entry.activeRun
            ? input.activePollIntervalMs
            : input.pollIntervalMs
        entry.rescheduleImmediate = false
        schedule(entry, generation, nextDelay)
      }
      return entry.revoked
        ? revokedHostResult(entry)
        : {
            kind: 'ok',
            payload: pollRes.payload,
            heartbeatAt: pollRes.heartbeatAt,
            revokedRunIds: pollRes.revokedRunIds
          }
    } catch (error) {
      // A malformed job or local journal error must not end polling, or revocations stop arriving.
      const message = truncateHostText(error instanceof Error ? error.message : 'Poll failed', 512)
      entry.error = entry.revoked ? entry.error : message
      schedule(entry, generation, input.errorRetryMs)
      return { kind: 'retry-error', message }
    } finally {
      entry.polling = false
    }
  }

  return { schedule, runPollCycle }
}
