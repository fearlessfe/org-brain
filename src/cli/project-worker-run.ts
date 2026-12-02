import { once } from 'node:events'
import { join } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { forceTerminateProcessTree } from '@orca/process-host/process-tree-termination'
import type { z } from 'zod'
import type { jobSchema } from './project-worker-journal'
import { writeJournal } from './project-worker-journal'

// The host service permits reassignment after 30 seconds without an observation.
const observationLeaseMs = 30_000

export function startWorkerRun(
  cwd: string,
  journal: string,
  job: z.infer<typeof jobSchema>,
  hostEndpoint: string
) {
  const endpoint = new URL(hostEndpoint)
  endpoint.pathname = endpoint.pathname.replace(/execution-host$/, 'execution-context/mcp')
  const child = spawnProcess({
    program: process.execPath,
    args: [join(__dirname, 'project-worker-supervisor.js'), '--managed'],
    cwd,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['pipe', 'ignore', 'ignore', 'ipc'],
    detached: true
  })
  let terminated: Promise<boolean> | undefined
  const terminate = () => (terminated ??= forceTerminateProcessTree(child))
  let reason = 'The execution supervisor stopped before recording a delivery.'
  let expired: NodeJS.Timeout | undefined
  const expiredLease = () => {
    reason = 'The execution host lost contact with the task service and stopped the agent.'
    void terminate().catch(() => false)
  }
  const renew = () => {
    clearTimeout(expired)
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      expired = setTimeout(expiredLease, observationLeaseMs)
      expired.unref()
    }
  }
  renew()
  const exited = once(child, 'exit')
    .catch(() => undefined)
    .then(async () => {
      clearTimeout(expired)
      // On Windows the supervisor's kernel job handle closes with it.
      if (process.platform !== 'win32' && child.pid && !(await terminate())) {
        throw new Error('Could not verify that the previous execution process group stopped.')
      }
      await writeJournal(join(journal, 'result.json'), { kind: 'fail', evidence: reason }, false)
    })
  void exited.catch(() => {})
  child.stdin?.on('error', () => {})
  child.stdin?.end(JSON.stringify({ job, journal, cwd, endpoint: endpoint.href }))
  return {
    id: job.runId,
    renew,
    async stop() {
      if (
        child.pid &&
        child.exitCode === null &&
        child.signalCode === null &&
        !(await terminate())
      ) {
        throw new Error('Could not stop the previous execution process tree.')
      }
      await exited
    },
    async check() {
      if (child.exitCode !== null || child.signalCode !== null || !child.pid) {
        await exited
      }
    }
  }
}
