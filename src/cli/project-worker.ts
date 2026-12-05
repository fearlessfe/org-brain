import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { lock } from 'proper-lockfile'
import { startWorkerRun } from './project-worker-run'
import { uptime } from 'node:os'
import { z } from 'zod'
import { resolveExecutableCommandAsync } from '../shared/shell/command-resolution/node-cli-command-async-resolution'
import { supportsProjectPi } from './project-pi-runtime'
import { readExecutionConnection } from './project-execution-agent'
import {
  fsError,
  hostConnection,
  type workerConnection,
  readWorkerRegistration,
  prepareWorkerDirectory,
  jobSchema,
  planJobSchema,
  receiptSchema,
  readJournal,
  writeJournal,
  workerDirectory,
  journalDirectory,
  journalTime
} from './project-worker-journal'

class HostRejected extends Error {}
class RunRetired extends Error {}
class LegacyHostProtocol extends Error {}
async function probeHostAgents(cwd: string) {
  const agents = await Promise.all(
    planJobSchema.shape.agent.options.map(async (agent) =>
      (agent === 'pi' ? await supportsProjectPi(cwd) : await resolveExecutableCommandAsync(agent))
        ? agent
        : null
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
  if (body.kind !== 'poll' && [404, 409].includes(res.status)) {
    throw new RunRetired()
  }
  if ([400, 401, 403, 404, 409, 410].includes(res.status)) {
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
  await prepareWorkerDirectory(root)
  const stop = new AbortController()
  const release = await lock(root, { onCompromised: (error) => stop.abort(error) })
  try {
    await listenForJobs(cwd, root, replace, stop)
  } finally {
    await release()
  }
}

async function listenForJobs(cwd: string, root: string, replace: boolean, stop: AbortController) {
  const registrationFile = join(root, 'host.json')
  let connection = replace ? null : await readWorkerRegistration(registrationFile)
  if (!connection) {
    const host = await readExecutionConnection(
      hostConnection,
      'execution-host',
      'Paste the host connection from Orca, then press Enter: '
    )
    await writeJournal(registrationFile, { ...host, workerId: randomUUID() }, replace, {
      credential: true
    })
    connection = await readWorkerRegistration(registrationFile)
  }
  if (!connection) {
    throw new Error('Cannot read the execution host registration.')
  }
  process.stderr.write(
    `Listening for approved tasks in ${cwd}. Press Ctrl+C to stop the worker and its active task.\n`
  )
  let active: ReturnType<typeof startWorkerRun> | undefined
  const interrupt = () => stop.abort()
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', interrupt)
  let progress: { id: string; answer: string } | undefined
  let contact = true
  let legacy = false
  let advertiseRoom = true
  let agyInstalled = false
  let includePi = true
  let rework = true
  let capabilities: Awaited<ReturnType<typeof probeHostAgents>> | undefined
  try {
    while (!stop.signal.aborted) {
      try {
        if (
          !legacy &&
          (!capabilities || Date.now() - Date.parse(capabilities.checkedAt) >= 60_000)
        ) {
          capabilities = await probeHostAgents(cwd)
          agyInstalled = advertiseRoom && Boolean(await resolveExecutableCommandAsync('agy'))
          if (!includePi) {
            capabilities.agents = capabilities.agents.filter((agent) => agent !== 'pi')
          }
        }
        const { job } = z.object({ job: jobSchema.nullable() }).parse(
          await post(
            connection,
            {
              kind: 'poll',
              ...(advertiseRoom &&
                capabilities && {
                  roomAgents: [
                    ...capabilities.agents.filter((agent) => agent === 'kimi' || agent === 'codex'),
                    ...(agyInstalled ? ['agy'] : [])
                  ]
                }),
              capabilities: capabilities && { ...capabilities, ...(rework && { rework: true }) }
            },
            stop.signal
          )
        )
        if (!contact) {
          process.stderr.write('Execution host reconnected.\n')
        }
        contact = true
        if (active && active.id !== job?.runId) {
          await active.stop()
          active = undefined
        }
        await active?.check()
        if (job) {
          const directory = join(root, connection.hostId, job.runId)
          await journalDirectory(directory)
          const receipt = await readJournal(join(directory, 'result.json'), receiptSchema)
          if (receipt) {
            await post(connection, { ...receipt, runId: job.runId }, stop.signal)
          } else if (!active && (await journalTime(join(directory, 'started.json'))) === null) {
            try {
              active = startWorkerRun(cwd, directory, job, connection.endpoint)
            } catch {
              await writeJournal(
                join(directory, 'result.json'),
                {
                  kind: 'fail',
                  evidence: 'The execution host could not start the task supervisor.'
                },
                false
              )
            }
          } else {
            const heartbeat = await journalTime(join(directory, 'heartbeat'))
            const verdict =
              heartbeat !== null && Date.now() - heartbeat < 12000 ? 'live' : 'unverifiable'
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
            } else if (heartbeat !== null || !active) {
              if (job.room && active) {
                const answer = await readJournal(
                  join(directory, 'room-progress.json'),
                  z.string().min(1).max(48000)
                )
                if (answer && (progress?.id !== job.runId || progress.answer !== answer)) {
                  await post(
                    connection,
                    { kind: 'room-progress', runId: job.runId, answer },
                    stop.signal
                  )
                  progress = { id: job.runId, answer }
                }
              }
              await post(connection, { kind: 'observe', runId: job.runId, verdict }, stop.signal)
              if (verdict === 'live') {
                active?.renew()
              }
            }
          }
        }
      } catch (error) {
        if (stop.signal.aborted) {
          break
        }
        if (error instanceof LegacyHostProtocol) {
          if (advertiseRoom) {
            advertiseRoom = false
            capabilities = undefined
            continue
          }
          if (includePi && capabilities?.agents.includes('pi')) {
            includePi = false
            capabilities = undefined
            continue
          }
          capabilities = undefined
          if (rework) {
            rework = false
          } else {
            legacy = true
          }
          continue
        }
        if (error instanceof RunRetired) {
          await active?.stop()
          active = undefined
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
    await active?.stop()
  }
}

async function supervisorExited(directory: string) {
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
