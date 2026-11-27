import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { spawnProcess } from '@orca/process-host'
import { z } from 'zod'
import { resolveExecutableCommandAsync } from '../shared/shell/command-resolution/node-cli-command-async-resolution'
import { readExecutionConnection } from './project-execution-agent'
import {
  hostConnection,
  workerConnection,
  jobSchema,
  receiptSchema,
  readJournal,
  writeJournal,
  workerDirectory,
  journalDirectory,
  journalTime
} from './project-worker-journal'

class HostRejected extends Error {}
class LegacyHostProtocol extends Error {}
async function probeHostAgents() {
  const agents = await Promise.all(
    jobSchema.shape.agent.options.map(async (agent) =>
      (await resolveExecutableCommandAsync(agent)) ? agent : null
    )
  )
  return { agents: agents.filter((agent) => agent !== null), checkedAt: new Date().toISOString() }
}
async function post(
  connection: z.infer<typeof workerConnection>,
  body: Record<string, unknown>,
  signal: AbortSignal
) {
  const res = await fetch(connection.endpoint, {
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: `Bearer ${connection.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, workerId: connection.workerId }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)])
  })
  if (res.status === 400 && body.capabilities) {
    throw new LegacyHostProtocol()
  }
  if ([400, 401, 403, 404, 410].includes(res.status)) {
    throw new HostRejected(
      'Host authorization is unavailable. Check the project and use --force to pair a new connection.'
    )
  }
  if (!res.ok) {
    throw new Error(`Host service unavailable (${res.status}).`)
  }
  return res.json()
}

export async function runProjectWorker(cwd: string, replace = false) {
  if (process.env.ORCA_CLI_CWD && process.cwd() !== cwd) {
    throw new Error('Run the installed Orca CLI directly on the execution host.')
  }
  cwd = await realpath(cwd)
  const root = workerDirectory(cwd)
  await journalDirectory(root)
  const registrationFile = join(root, 'host.json')
  let connection = replace ? null : await readJournal(registrationFile, workerConnection)
  if (!connection) {
    const host = await readExecutionConnection(
      hostConnection,
      'execution-host',
      'Paste the host connection from Orca, then press Enter: '
    )
    await writeJournal(registrationFile, { ...host, workerId: randomUUID() }, replace)
    connection = await readJournal(registrationFile, workerConnection)
  }
  if (!connection) {
    throw new Error('Cannot read the execution host registration.')
  }
  process.stderr.write(`Listening for approved tasks in ${cwd}. Press Ctrl+C to disconnect.\n`)
  const stop = new AbortController()
  const interrupt = () => stop.abort()
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', interrupt)
  let contact = true
  let legacy = false
  let rework = true
  let capabilities: Awaited<ReturnType<typeof probeHostAgents>> | undefined
  try {
    while (!stop.signal.aborted) {
      try {
        if (
          !legacy &&
          (!capabilities || Date.now() - Date.parse(capabilities.checkedAt) >= 60_000)
        ) {
          capabilities = await probeHostAgents()
        }
        const { job } = z.object({ job: jobSchema.nullable() }).parse(
          await post(
            connection,
            {
              kind: 'poll',
              capabilities: capabilities && { ...capabilities, ...(rework && { rework: true }) }
            },
            stop.signal
          )
        )
        if (!contact) {
          process.stderr.write('Execution host reconnected.\n')
        }
        contact = true
        if (job) {
          const directory = join(root, connection.hostId, job.runId)
          await journalDirectory(directory)
          const receipt = await readJournal(join(directory, 'result.json'), receiptSchema)
          if (receipt) {
            await post(connection, { ...receipt, runId: job.runId }, stop.signal)
          } else if ((await journalTime(join(directory, 'started.json'))) === null) {
            const endpoint = new URL(connection.endpoint)
            endpoint.pathname = `${endpoint.pathname.slice(0, -'execution-host'.length)}execution-context/mcp`
            const processHandle = spawnProcess({
              program: process.execPath,
              args: [join(__dirname, 'project-worker-supervisor.js')],
              cwd,
              env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
              stdio: ['pipe', 'ignore', 'ignore'],
              detached: true
            })
            processHandle.on('error', () => {})
            processHandle.stdin?.on('error', () => {})
            processHandle.stdin?.end(
              JSON.stringify({ job, journal: directory, cwd, endpoint: endpoint.href })
            )
            processHandle.unref()
          } else {
            const heartbeat = await journalTime(join(directory, 'heartbeat'))
            const verdict =
              heartbeat !== null && Date.now() - heartbeat < 12000 ? 'live' : 'unverifiable'
            await post(connection, { kind: 'observe', runId: job.runId, verdict }, stop.signal)
          }
        }
      } catch (error) {
        if (stop.signal.aborted) {
          break
        }
        if (error instanceof LegacyHostProtocol) {
          capabilities = undefined
          if (rework) {
            rework = false
          } else {
            legacy = true
          }
          continue
        }
        if (error instanceof HostRejected) {
          throw error
        }
        if (contact) {
          process.stderr.write('Waiting to reconcile with the project service.\n')
        }
        contact = false
      }
      await delay(contact ? 2000 : 5000, undefined, { signal: stop.signal }).catch(() => {})
    }
  } finally {
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', interrupt)
  }
}
