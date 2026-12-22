import { parallelProgress } from './project-execution-contract-bridge'
import path from 'node:path'
import {
  postHostAction,
  type ActiveHostEntry,
  type PostResult
} from './desktop-execution-host-protocol'
import {
  ensureStartupProcessJournalReconciled,
  revokedHostResult,
  revokeHostEntryState,
  revokeRunsOnHostEntry
} from './desktop-execution-host-revocation-actions'
import {
  ensureJournalDirectory,
  ExecutionHostJobSchema,
  ExecutionHostReceiptSchema,
  journalTime,
  readJournal,
  resolveSupervisorScriptPath,
  startDesktopWorkerRun,
  supervisorExited,
  writeJournal,
  type ExecutionHostJob
} from './desktop-execution-host-runner'
import type { StoredHostCredential } from './desktop-execution-host-store'
import type { ReadyWorkspaceRepository } from './workspace-local-project-sync'

export {
  ensureStartupProcessJournalReconciled,
  revokedHostResult,
  revokeHostEntryState,
  revokeRunsOnHostEntry
}

export function extractPolledExecutionJob(
  data: unknown,
  revokedRunIds: ReadonlySet<string>
): { rawJobId: string | null; job: ExecutionHostJob | null } {
  const rawJob = typeof data === 'object' && data !== null && 'job' in data ? data.job : undefined
  const rawJobId =
    typeof rawJob === 'object' &&
    rawJob !== null &&
    'runId' in rawJob &&
    typeof rawJob.runId === 'string'
      ? rawJob.runId
      : null
  const job =
    rawJob === null || rawJob === undefined || (rawJobId && revokedRunIds.has(rawJobId))
      ? null
      : ExecutionHostJobSchema.parse(rawJob)
  return { rawJobId, job }
}

export async function executeExecutionJobStep(input: {
  entry: ActiveHostEntry
  credential: StoredHostCredential
  runsDirectory: string
  job: ExecutionHostJob
  readyRepos: ReadyWorkspaceRepository[]
  onFailureOrRevocation: (res: Exclude<PostResult, { kind: 'ok' }>) => Promise<void>
  onRevokedRuns: (revokedIds: readonly string[], message: string) => Promise<void>
}): Promise<void> {
  const { entry, credential, job, readyRepos } = input
  const journalDir = path.join(input.runsDirectory, credential.hostId, job.runId)
  const [receipt, startedAt, , supervisorPath] = await Promise.all([
    readJournal(path.join(journalDir, 'result.json'), ExecutionHostReceiptSchema),
    journalTime(path.join(journalDir, 'started.json')),
    ensureJournalDirectory(journalDir),
    resolveSupervisorScriptPath()
  ])
  if (receipt) {
    const settleRes = await postHostAction(
      credential,
      { ...receipt, runId: job.runId },
      false,
      entry.controller.signal
    )
    if (settleRes.kind !== 'ok') {
      await input.onFailureOrRevocation(settleRes)
      return
    }
    if (entry.activeRun?.id === job.runId && entry.activeRun.isTreeStopped()) {
      entry.activeRun = null
    }
    if (settleRes.revokedRunIds.length > 0) {
      await input.onRevokedRuns(settleRes.revokedRunIds, 'Execution run revoked during settlement.')
    }
    return
  }
  if (!entry.activeRun && startedAt === null) {
    const targetCwd = readyRepos[0]?.localPath
    if (!targetCwd) {
      await writeJournal(
        path.join(journalDir, 'result.json'),
        { kind: 'fail', evidence: 'No ready local repository is configured on this desktop host.' },
        false
      )
      return
    }
    try {
      entry.activeRun = await startDesktopWorkerRun({
        cwd: targetCwd,
        journal: journalDir,
        job,
        hostEndpoint: credential.endpoint,
        hostId: credential.hostId,
        supervisorPath
      })
    } catch {
      await writeJournal(
        path.join(journalDir, 'result.json'),
        { kind: 'fail', evidence: 'The execution host could not start the task supervisor.' },
        false
      )
    }
    return
  }
  const heartbeat = await journalTime(path.join(journalDir, 'heartbeat'))
  const verdict = heartbeat !== null && Date.now() - heartbeat < 12_000 ? 'live' : 'unverifiable'
  if (
    (!entry.activeRun || entry.activeRun.isTreeStopped()) &&
    verdict === 'unverifiable' &&
    (await supervisorExited(journalDir))
  ) {
    await writeJournal(
      path.join(journalDir, 'result.json'),
      {
        kind: 'fail',
        evidence:
          'The execution host restarted or its supervisor exited before recording a delivery.'
      },
      false
    )
    return
  }
  if (heartbeat !== null || !entry.activeRun) {
    const obsRes = await postHostAction(
      credential,
      {
        kind: 'observe',
        runId: job.runId,
        verdict,
        ...(!job.room &&
          job.parallel && {
            progress:
              (await readJournal(path.join(journalDir, 'progress.json'), parallelProgress())) ??
              undefined
          })
      },
      false,
      entry.controller.signal
    )
    if (obsRes.kind !== 'ok') {
      await input.onFailureOrRevocation(obsRes)
      return
    }
    if (obsRes.revokedRunIds.length > 0) {
      await input.onRevokedRuns(obsRes.revokedRunIds, 'Execution run revoked during observation.')
    } else if (verdict === 'live') {
      entry.activeRun?.renew()
    }
  }
}
