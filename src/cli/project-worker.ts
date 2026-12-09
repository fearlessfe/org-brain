import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { lock } from 'proper-lockfile'
import type { z } from 'zod'
import { workerRegistrationFile } from '../shared/project-worker-registration'
import {
  journalDirectory,
  journalTime,
  type jobSchema,
  prepareWorkerDirectory,
  readJournal,
  receiptSchema,
  type workerConnection,
  workerDirectory,
  writeJournal
} from './project-worker-journal'
import { reconcileHostProcessJournalsOnStartup } from './project-worker-process-journal'
import { type ActiveWorkerRun, startWorkerRun, supervisorExited } from './project-worker-run'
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

export { postWorkerControl }

export type ProjectWorkerOptions = {
  pollIntervalMs?: number
  retryIntervalMs?: number
  terminationGraceMs?: number
  startRun?: typeof startWorkerRun
  fetchImpl?: typeof fetch
  signal?: AbortSignal
}

type WorkerConnection = z.infer<typeof workerConnection>
type WorkerJob = z.infer<typeof jobSchema>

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
  const shutdownHost = (error: HostRevoked) =>
    shutdownRevokedWorkerHost({ ...stopContext, error, stop })
  const handleRevocationLists = createRevocationStopper({
    ...stopContext,
    revokedRuns,
    signal: stop.signal
  })

  async function processJobStep(effectiveJob: WorkerJob) {
    const directory = join(root, activeConnection.hostId, effectiveJob.runId)
    await journalDirectory(directory)
    const receipt = await readJournal(join(directory, 'result.json'), receiptSchema)
    if (receipt) {
      const res = await postWorkerControl(
        activeConnection,
        { ...receipt, runId: effectiveJob.runId },
        stop.signal,
        fetchImpl
      )
      await handleRevocationLists(res.revokedRunIds, 'Run revoked before completion.', res.payload)
      return
    }
    if (
      !activeRuns.has(effectiveJob.runId) &&
      (await journalTime(join(directory, 'started.json'))) === null
    ) {
      try {
        activeRuns.set(
          effectiveJob.runId,
          startRun(cwd, directory, effectiveJob, activeConnection.endpoint, {
            hostId: activeConnection.hostId,
            terminationGraceMs: options?.terminationGraceMs
          })
        )
      } catch {
        await writeJournal(
          join(directory, 'result.json'),
          { kind: 'fail', evidence: 'The execution host could not start the task supervisor.' },
          false
        )
      }
      return
    }
    const active = activeRuns.get(effectiveJob.runId)
    const heartbeat = await journalTime(join(directory, 'heartbeat'))
    const verdict = heartbeat !== null && Date.now() - heartbeat < 12000 ? 'live' : 'unverifiable'
    if (!active && verdict === 'unverifiable' && (await supervisorExited(directory))) {
      await writeJournal(
        join(directory, 'result.json'),
        {
          kind: 'fail',
          evidence:
            'The execution host restarted or its supervisor exited before recording a delivery.'
        },
        false
      )
      return
    }
    if (heartbeat !== null || !active) {
      const obs = await postWorkerControl(
        activeConnection,
        { kind: 'observe', runId: effectiveJob.runId, verdict },
        stop.signal,
        fetchImpl
      )
      if (obs.revokedRunIds.length > 0) {
        await handleRevocationLists(
          obs.revokedRunIds,
          'Run revoked during observation.',
          obs.payload
        )
      } else if (verdict === 'live') {
        active?.renew()
      }
    }
  }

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
          buildWorkerPollBody(capState, reportedRunIds),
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
          await processJobStep(effectiveJob)
        }
      } catch (error) {
        if (stop.signal.aborted) {
          break
        }
        if (error instanceof LegacyHostProtocol) {
          applyLegacyCapabilityFallback(capState)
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
