import type { LocalDispatchNativeExecutor } from '../../shared/project-assistant-host'
import {
  ensureStartupProcessJournalReconciled,
  executeExecutionJobStep,
  extractPolledExecutionJob,
  revokedHostResult,
  revokeHostEntryState,
  revokeRunsOnHostEntry
} from './desktop-execution-host-jobs'
import {
  finalizeOkRevocations,
  reconcilePolledActiveRun,
  runDesktopV2DispatchStep
} from './desktop-execution-host-v2'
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
import type { DesktopHostControlKind } from './desktop-execution-host-revocation'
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
  dispatchesDirectory?: string
  localDispatchExecutor?: LocalDispatchNativeExecutor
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

  // Live dispatch leases (30 s) lapse if the next cycle waits out the error backoff.
  const failureRetryMs = (entry: ActiveHostEntry) =>
    entry.liveDispatchCount > 0 ? input.activePollIntervalMs : input.errorRetryMs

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
      if (entry.includeParallel !== false) {
        entry.includeParallel = false
      } else if (entry.protocolTier < 2) {
        entry.protocolTier = entry.protocolTier === 0 ? 1 : 2
      }
      if (isPoll) {
        schedule(entry, generation, 0)
      }
      return { kind: 'retry-error', message: 'Retrying with legacy capabilities' }
    }
    if (isPoll) {
      entry.error = res.message
      schedule(entry, generation, failureRetryMs(entry))
    }
    return res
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
      const v2Supported = Boolean(input.localDispatchExecutor?.isAvailable())
      const pollBody = buildPollBody({
        workerId: credential.workerId,
        tools,
        readyRepositoryIds: readyRepos.map((repo) => repo.cloudRepositoryId),
        includeParallel: entry.includeParallel !== false,
        protocolTier: entry.protocolTier,
        activeRunIds: liveRunIds(entry),
        dispatchProtocolV2: v2Supported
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
        ctxFor(entry, generation, credential),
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
      await reconcilePolledActiveRun(entry, effectiveJob?.runId)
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
      const onRevokeHost = async (rev: {
        code: string
        message: string
        explicitRevocation: boolean
      }): Promise<DesktopControlCallResult> => {
        await revokeHostEntryState({
          ...ctxFor(entry, generation, credential),
          ...rev,
          clearCredential: true
        })
        return { kind: 'host-revoked', code: rev.code, message: rev.message }
      }
      const v2 = await runDesktopV2DispatchStep({
        entry,
        credential,
        dispatchesDirectory: input.dispatchesDirectory,
        localDispatchExecutor: input.localDispatchExecutor,
        tools,
        readyRepos,
        onWake: () => schedule(entry, generation, 0),
        onRevokeHost
      })
      if (v2.revoked) {
        return v2.revoked
      }
      if (!entry.revoked && !entry.controller.signal.aborted && input.isCurrent(generation)) {
        const nextDelay = entry.rescheduleImmediate
          ? 0
          : effectiveJob || entry.activeRun || v2.activeCount > 0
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
      schedule(entry, generation, failureRetryMs(entry))
      return { kind: 'retry-error', message }
    } finally {
      entry.polling = false
    }
  }

  return { schedule, runPollCycle }
}
