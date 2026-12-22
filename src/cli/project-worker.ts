import { realpath } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { lock } from 'proper-lockfile'
import type { z } from 'zod'
import { workerRegistrationFile } from '../shared/project-worker-registration'
import {
  prepareWorkerDirectory,
  type workerConnection,
  workerDirectory
} from './project-worker-journal'
import { reconcileHostProcessJournalsOnStartup } from './project-worker-process-journal'
import {
  type ActiveWorkerRun,
  processLegacyWorkerJobStep,
  startWorkerRun
} from './project-worker-run'
import {
  createRevocationStopper,
  shutdownRevokedWorkerHost,
  stopAllActiveWorkerRuns
} from './project-worker-stop-ack'
import {
  applyLegacyCapabilityFallback,
  buildWorkerPollBody,
  createWorkerCapabilityState,
  extractPolledJob,
  HostRevoked,
  LegacyHostProtocol,
  postWorkerControl,
  pruneOrCheckActiveRuns,
  reconcilePolledRunReceipt,
  refreshWorkerCapabilities,
  resolveWorkerConnection,
  RunRevoked
} from './project-worker-transport'
import { createCliV2DispatchSession, type CliV2DispatchOptions } from './project-worker-v2'

export { postWorkerControl }

export type ProjectWorkerOptions = CliV2DispatchOptions & {
  pollIntervalMs?: number
  retryIntervalMs?: number
  terminationGraceMs?: number
  startRun?: typeof startWorkerRun
  fetchImpl?: typeof fetch
  signal?: AbortSignal
}

type WorkerConnection = z.infer<typeof workerConnection>

export async function runProjectWorker(
  cwd: string,
  replace = false,
  options?: ProjectWorkerOptions
) {
  if (process.env.ORCA_CLI_CWD && process.cwd() !== cwd) {
    throw new Error('Run the installed Orca CLI directly on the execution host.')
  }
  cwd = await realpath(cwd)
  const root = workerDirectory(cwd)
  await prepareWorkerDirectory(root)
  const stop = new AbortController()
  const onCallerAbort = () => stop.abort(options?.signal?.reason)
  options?.signal?.addEventListener('abort', onCallerAbort, { once: true })
  if (options?.signal?.aborted) {
    onCallerAbort()
  }
  const release = await lock(root, { onCompromised: (error) => stop.abort(error) })
  try {
    await listenForJobs(cwd, root, replace, stop, options)
  } finally {
    options?.signal?.removeEventListener('abort', onCallerAbort)
    await release()
  }
}

async function listenForJobs(
  cwd: string,
  root: string,
  replace: boolean,
  stop: AbortController,
  options?: ProjectWorkerOptions
) {
  const activeConnection: WorkerConnection = await resolveWorkerConnection(
    workerRegistrationFile(root),
    replace
  )
  const pollIntervalMs = options?.pollIntervalMs ?? 2000
  const retryIntervalMs = options?.retryIntervalMs ?? 5000
  const startRun = options?.startRun ?? startWorkerRun
  const fetchImpl = options?.fetchImpl ?? fetch
  const graceMs = options?.terminationGraceMs

  process.stderr.write(
    `Listening for approved tasks in ${cwd}. Press Ctrl+C to stop the worker and its active task.\n`
  )
  const activeRuns = new Map<string, ActiveWorkerRun>()
  const revokedRuns = new Set<string>()
  const ackedRevokedRuns = new Set<string>()
  const { stoppedRunIds, unstoppedRunIds } = await reconcileHostProcessJournalsOnStartup({
    root,
    hostId: activeConnection.hostId,
    activeRunIds: new Set(),
    graceMs
  })
  const pendingStoppedRuns = new Set<string>(stoppedRunIds)
  const unstoppedOrphanRuns = new Set<string>(unstoppedRunIds)
  const stopContext = {
    root,
    connection: activeConnection,
    activeRuns,
    pendingStoppedRuns,
    unstoppedOrphanRuns,
    ackedRevokedRuns,
    terminationGraceMs: graceMs,
    fetchImpl
  }
  const v2 = await createCliV2DispatchSession({
    root,
    cwd,
    hostId: activeConnection.hostId,
    projectId: activeConnection.projectId,
    endpoint: activeConnection.endpoint,
    token: activeConnection.token,
    workerId: activeConnection.workerId,
    fetchImpl,
    terminationGraceMs: graceMs,
    options
  })
  const shutdownHost = async (error: HostRevoked) => {
    await v2.controller
      .stopAll(error.message, { sendStopAck: true, code: error.code })
      .catch(() => {})
    await shutdownRevokedWorkerHost({ ...stopContext, error, stop })
  }
  const handleRevocationLists = createRevocationStopper({
    ...stopContext,
    revokedRuns,
    signal: stop.signal
  })

  const interrupt = () => stop.abort()
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', interrupt)
  let contact = true
  let finalStopFailure: Error | null = null
  const capState = createWorkerCapabilityState()
  try {
    while (!stop.signal.aborted) {
      let immediatePoll = false
      try {
        await refreshWorkerCapabilities(cwd, capState)
        const reportedRunIds = [...new Set([...activeRuns.keys(), ...unstoppedOrphanRuns])]
        const pollResult = await postWorkerControl(
          activeConnection,
          buildWorkerPollBody(capState, reportedRunIds, v2.readyRepositoryIds),
          stop.signal,
          fetchImpl
        )
        if (!contact) {
          process.stderr.write('Execution host reconnected.\n')
        }
        contact = true
        await handleRevocationLists(
          pollResult.revokedRunIds,
          'Run revoked before completion.',
          pollResult.payload
        )
        const { rawJobId, job: effectiveJob } = extractPolledJob(pollResult.payload, revokedRuns)
        if (rawJobId && !effectiveJob) {
          await reconcilePolledRunReceipt({
            root,
            connection: activeConnection,
            runId: rawJobId,
            signal: stop.signal,
            fetchImpl,
            ackedRevokedRuns
          })
        }
        await pruneOrCheckActiveRuns(activeRuns, effectiveJob?.runId)
        if (effectiveJob) {
          await processLegacyWorkerJobStep({
            cwd,
            root,
            connection: activeConnection,
            effectiveJob,
            activeRuns,
            startRun,
            fetchImpl,
            signal: stop.signal,
            terminationGraceMs: graceMs,
            handleRevocationLists
          })
        }
        if (capState.includeProtocolCapabilities && !capState.legacy) {
          const v2Agents = (capState.capabilities?.agents ?? []).filter(
            (agent) => agent === 'codex' || agent === 'claude' || agent === 'kimi'
          )
          const v2Outcome = await v2.controller.runCycle({
            agents: v2Agents,
            readyRepositories: v2.readyRepositories,
            signal: stop.signal
          })
          if (v2Outcome.kind === 'host-revoked') {
            await shutdownHost(
              new HostRevoked(v2Outcome.code, v2Outcome.message, v2Outcome.explicitRevocation)
            )
            break
          }
          if (v2Outcome.kind === 'retry-error') {
            if (contact) {
              process.stderr.write(
                'Waiting to reconcile local dispatches with the project service.\n'
              )
            }
            contact = false
          }
        }
      } catch (error) {
        if (stop.signal.aborted) {
          break
        }
        if (error instanceof LegacyHostProtocol) {
          applyLegacyCapabilityFallback(capState, error)
          continue
        }
        if (error instanceof HostRevoked) {
          await shutdownHost(error)
          break
        }
        if (error instanceof RunRevoked) {
          const targetIds =
            error.detail.runIds.length > 0 ? error.detail.runIds : [...activeRuns.keys()]
          try {
            await handleRevocationLists(
              targetIds,
              error.detail.message,
              undefined,
              error.detail.code
            )
          } catch (ackError) {
            if (ackError instanceof HostRevoked) {
              await shutdownHost(ackError)
              break
            }
          }
          contact = true
          if (error.detail.verifyHost) {
            immediatePoll = true
            continue
          }
        } else {
          if (contact) {
            process.stderr.write('Waiting to reconcile with the project service.\n')
          }
          contact = false
        }
      }
      if (!immediatePoll && !stop.signal.aborted) {
        await delay(contact ? pollIntervalMs : retryIntervalMs, undefined, {
          signal: stop.signal
        }).catch(() => {})
      }
    }
  } finally {
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', interrupt)
    await v2.controller.stopAll('Execution host stopped.').catch(() => {})
    v2.controller.dispose()
    const { failure } = await stopAllActiveWorkerRuns({
      root,
      hostId: activeConnection.hostId,
      activeRuns,
      unstoppedOrphanRuns,
      reason: 'Execution host stopped.',
      terminationGraceMs: options?.terminationGraceMs
    })
    finalStopFailure = failure
  }
  if (finalStopFailure) {
    throw finalStopFailure
  }
}
