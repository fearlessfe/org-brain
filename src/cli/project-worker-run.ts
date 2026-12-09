import { once } from 'node:events'
import { uptime } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import {
  childProcessHasExited,
  posixProcessGroupQuiet,
  processGroupExists
} from '@orca/process-host/process-tree-termination'
import { z } from 'zod'
import type { jobSchema } from './project-worker-journal'
import { fsError, journalTime, readJournal, writeJournal } from './project-worker-journal'
import { DEFAULT_TERMINATION_GRACE_MS, terminateChildProcessTree } from './project-worker-process'
import {
  markRunProcessJournalStopped,
  writeRunProcessJournalSync
} from './project-worker-process-journal'

// The host service permits reassignment after 30 seconds without an observation.
const observationLeaseMs = 30_000

export type ActiveWorkerRun = {
  id: string
  renew(): void
  stop(stopReason?: string): Promise<void>
  check(): Promise<boolean>
  isTreeStopped?: () => boolean
}

export type StartWorkerRunOptions = {
  hostId?: string
  supervisorScript?: string
  terminationGraceMs?: number
}

export function startWorkerRun(
  cwd: string,
  journal: string,
  job: z.infer<typeof jobSchema>,
  hostEndpoint: string,
  options?: StartWorkerRunOptions
): ActiveWorkerRun {
  const endpoint = new URL(hostEndpoint)
  endpoint.pathname = endpoint.pathname.replace(
    /execution-host$/,
    job.room ? 'room-cli/mcp' : 'execution-context/mcp'
  )
  const supervisorScript =
    options?.supervisorScript ?? join(__dirname, 'project-worker-supervisor.js')
  const graceMs = options?.terminationGraceMs ?? DEFAULT_TERMINATION_GRACE_MS
  const hostId = options?.hostId ?? (basename(dirname(journal)) || 'cli-host')
  const child = spawnProcess({
    program: process.execPath,
    args: [supervisorScript, '--managed'],
    cwd,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['pipe', 'ignore', 'ignore', 'ipc'],
    detached: true
  })
  if (child.pid) {
    writeRunProcessJournalSync(journal, { runId: job.runId, hostId, pid: child.pid })
  }
  let treeStopped = !child.pid
  let terminated: Promise<boolean> | undefined
  const terminate = () => (terminated ??= terminateChildProcessTree(child, graceMs))
  let reason = 'The execution supervisor stopped before recording a delivery.'
  let expired: NodeJS.Timeout | undefined
  const expiredLease = () => {
    reason = 'The execution host lost contact with the task service and stopped the agent.'
    void terminate().catch(() => false)
  }
  const renew = () => {
    clearTimeout(expired)
    if (child.pid && !childProcessHasExited(child)) {
      expired = setTimeout(expiredLease, observationLeaseMs)
      expired.unref()
    }
  }
  renew()
  let groupNeedsVerification = false
  const exited = once(child, 'exit')
    .catch(() => undefined)
    .then(async () => {
      clearTimeout(expired)
      // A detached group can briefly outlive its leader while CLI descendants exit.
      if (process.platform !== 'win32' && child.pid && !(await posixProcessGroupQuiet(child.pid))) {
        groupNeedsVerification = !(await terminate())
      }
      if (!groupNeedsVerification) {
        treeStopped = true
        await markRunProcessJournalStopped(journal)
      }
      await writeJournal(join(journal, 'result.json'), { kind: 'fail', evidence: reason }, false)
    })
  void exited.catch(() => {})
  async function confirmExit() {
    await exited
    if (!treeStopped && process.platform !== 'win32' && child.pid) {
      if (!(await posixProcessGroupQuiet(child.pid))) {
        throw new Error('The previous execution process group is still active.')
      }
    }
    groupNeedsVerification = false
    if (!treeStopped) {
      treeStopped = true
      await markRunProcessJournalStopped(journal)
    }
  }
  child.stdin?.on('error', () => {})
  child.stdin?.end(JSON.stringify({ job, journal, cwd, endpoint: endpoint.href }))
  return {
    id: job.runId,
    renew,
    isTreeStopped: () => treeStopped,
    async stop(stopReason?: string) {
      if (stopReason) {
        reason = stopReason
      }
      const needsTermination =
        child.pid !== undefined &&
        (!childProcessHasExited(child) ||
          (process.platform !== 'win32' && processGroupExists(child.pid)))
      if (needsTermination && !(await terminate())) {
        throw new Error('Could not stop the previous execution process tree.')
      }
      await confirmExit()
    },
    async check() {
      if (childProcessHasExited(child) || !child.pid) {
        await confirmExit()
        return false
      }
      return true
    }
  }
}

export async function supervisorExited(directory: string) {
  const path = join(directory, 'started.json')
  const started = await readJournal(path, z.object({ pid: z.number().int().positive().optional() }))
  const recordedAt = await journalTime(path)
  if (recordedAt !== null && recordedAt < Date.now() - uptime() * 1000 - 2_000) {
    return true
  }
  if (started?.pid) {
    try {
      process.kill(started.pid, 0)
      return false
    } catch (error) {
      return fsError(error, 'ESRCH')
    }
  }
  // Legacy journals have no PID; only a reboot proves that their writer has gone.
  return false
}
