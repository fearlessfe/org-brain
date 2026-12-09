import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as executionAgent from './project-execution-agent'
import { postWorkerControl, runProjectWorker } from './project-worker'
import { writeJournal } from './project-worker-journal'
import { terminateChildProcessTree } from './project-worker-process'
import { startWorkerRun } from './project-worker-run'
import { HostRevoked, resolveWorkerConnection, RunRevoked } from './project-worker-transport'

const TOKEN_A = 'a'.repeat(64)
const CONTEXT_TOKEN_A = 'b'.repeat(64)
const AGENT_CHOICE = 'codex' as const
const TEST_ENDPOINT = 'https://assistant.example.test/v1/project-assistant/execution-host'

const TEST_SUPERVISOR_SOURCE = `
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

let raw = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => { raw += chunk })
process.stdin.on('end', () => {
  const { journal, job } = JSON.parse(raw)
  writeFileSync(join(journal, 'supervisor.pid'), String(process.pid))
  const descendant = spawn(
    process.execPath,
    ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"],
    { stdio: 'ignore' }
  )
  writeFileSync(join(journal, 'descendant.pid'), String(descendant.pid))
  writeFileSync(join(journal, 'started.json'), JSON.stringify({ startedAt: new Date().toISOString() }))
  writeFileSync(join(journal, 'heartbeat'), String(Date.now()))
  if (job.runId.endsWith('000000000002')) {
    writeFileSync(
      join(journal, 'result.json'),
      JSON.stringify({ kind: 'complete', artifact: 'ok', evidence: 'done' })
    )
    descendant.kill('SIGKILL')
    process.exit(0)
  }
  const beat = setInterval(() => {
    try {
      writeFileSync(join(journal, 'heartbeat'), String(Date.now()))
    } catch {}
  }, 40)
  beat.unref()
  process.on('SIGTERM', () => {
    // Intentionally ignore SIGTERM to verify tree-kill grace escalation to SIGKILL.
  })
})
`

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EPERM') {
      return true
    }
    return false
  }
}

async function waitForCondition(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 5000
): Promise<void> {
  await vi.waitFor(
    async () => {
      expect(await predicate()).toBe(true)
    },
    { timeout: timeoutMs, interval: 20 }
  )
}

async function readPidFile(file: string): Promise<number | null> {
  if (!existsSync(file)) {
    return null
  }
  const parsed = Number.parseInt((await readFile(file, 'utf8')).trim(), 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

type CapturedRequest = {
  kind: string
  body: Record<string, unknown>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseJsonRecord(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text)
  return isRecord(parsed) ? parsed : {}
}

function jsonResponse(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

function createMockFetchRouter(handler: (req: CapturedRequest) => Promise<Response> | Response): {
  requests: CapturedRequest[]
  fetchImpl: typeof fetch
} {
  const requests: CapturedRequest[] = []
  const fetchImpl: typeof fetch = async (_input, init) => {
    const text = typeof init?.body === 'string' ? init.body : ''
    const body = text ? parseJsonRecord(text) : {}
    const captured: CapturedRequest = {
      kind: typeof body.kind === 'string' ? body.kind : 'unknown',
      body
    }
    requests.push(captured)
    return await handler(captured)
  }
  return { requests, fetchImpl }
}

describe('project-worker explicit capabilities and active revocation shutdown', () => {
  const workerAborters: { controller: AbortController; done: Promise<unknown> }[] = []
  const cleanups: (() => Promise<void> | void)[] = []
  const trackedPids = new Set<number>()
  const originalUserData = process.env.ORCA_USER_DATA_PATH

  afterEach(async () => {
    vi.restoreAllMocks()
    while (workerAborters.length > 0) {
      const entry = workerAborters.pop()!
      entry.controller.abort()
      await entry.done.catch(() => {})
    }
    for (const pid of trackedPids) {
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {}
      try {
        process.kill(pid, 'SIGKILL')
      } catch {}
    }
    trackedPids.clear()
    while (cleanups.length > 0) {
      const fn = cleanups.pop()
      await fn?.()
    }
    process.env.ORCA_USER_DATA_PATH = originalUserData
  })

  async function setupWorkerSandbox(endpoint = TEST_ENDPOINT, hostId = randomUUID()) {
    const base = await mkdtemp(join(tmpdir(), 'orca-cli-worker-test-'))
    cleanups.push(() => rm(base, { recursive: true, force: true }))
    const userData = join(base, 'user-data')
    const rawCwd = join(base, 'repo')
    await mkdir(userData, { recursive: true })
    await mkdir(rawCwd, { recursive: true })
    const cwd = await realpath(rawCwd)
    process.env.ORCA_USER_DATA_PATH = userData

    const workerRoot = join(
      userData,
      'project-workers',
      createHash('sha256').update(cwd).digest('hex')
    )
    await mkdir(workerRoot, { recursive: true })
    const hostFile = join(workerRoot, 'host.json')
    const workerId = randomUUID()
    await writeJournal(
      hostFile,
      {
        hostId,
        endpoint,
        token: TOKEN_A,
        workerId,
        hostKind: 'cli',
        dispatchProtocolV2: false
      },
      true,
      { credential: true }
    )
    const supervisorPath = join(base, 'fake-supervisor.mjs')
    await writeFile(supervisorPath, TEST_SUPERVISOR_SOURCE, 'utf8')
    return { base, userData, cwd, workerRoot, hostId, workerId, supervisorPath }
  }

  it('persists explicit cli hostKind and falls back safely when an un-upgraded server rejects new capability keys', async () => {
    const hostId = randomUUID()
    const tempDir = await mkdtemp(join(tmpdir(), 'orca-cli-reg-'))
    cleanups.push(() => rm(tempDir, { recursive: true, force: true }))
    const regFile = join(tempDir, 'host.json')

    const abortController = new AbortController()
    let pollCount = 0
    const router = createMockFetchRouter((captured) => {
      if (captured.kind === 'poll') {
        pollCount += 1
        const caps = isRecord(captured.body.capabilities) ? captured.body.capabilities : undefined
        if (pollCount === 1) {
          expect(caps?.hostKind).toBe('cli')
          expect(caps?.dispatchProtocolV2).toBe(false)
          return jsonResponse(400, {
            error: {
              code: 'invalid-input',
              message: 'Unrecognized key(s) in object: hostKind, dispatchProtocolV2'
            }
          })
        }
        expect(caps?.hostKind).toBeUndefined()
        expect(caps?.dispatchProtocolV2).toBeUndefined()
        abortController.abort()
        return jsonResponse(200, { job: null })
      }
      return jsonResponse(200, { ok: true })
    })

    vi.spyOn(executionAgent, 'readExecutionConnection').mockImplementationOnce(async (schema) =>
      schema.parse({
        hostId,
        endpoint: TEST_ENDPOINT,
        token: TOKEN_A
      })
    )
    const registered = await resolveWorkerConnection(regFile, false)
    expect(registered.hostKind).toBe('cli')
    expect(registered.dispatchProtocolV2).toBe(false)
    const onDisk = parseJsonRecord(await readFile(regFile, 'utf8'))
    expect(onDisk.hostKind).toBe('cli')
    expect(onDisk.dispatchProtocolV2).toBe(false)

    const { cwd, supervisorPath } = await setupWorkerSandbox(TEST_ENDPOINT, hostId)
    const done = runProjectWorker(cwd, false, {
      pollIntervalMs: 10,
      retryIntervalMs: 10,
      signal: abortController.signal,
      fetchImpl: router.fetchImpl,
      startRun: (c, d, j, e, opts) =>
        startWorkerRun(c, d, j, e, { ...opts, supervisorScript: supervisorPath })
    })
    workerAborters.push({ controller: abortController, done })
    await done

    expect(pollCount).toBe(2)
  })

  it('kills detached child and SIGTERM-ignoring grandchild after short grace period via SIGKILL', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'orca-tree-kill-'))
    cleanups.push(() => rm(tempDir, { recursive: true, force: true }))
    const childPidFile = join(tempDir, 'grandchild.pid')
    const script = `
      import { spawn } from 'node:child_process'
      import { writeFileSync } from 'node:fs'
      process.on('SIGTERM', () => {})
      const grand = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: 'ignore' })
      writeFileSync(${JSON.stringify(childPidFile)}, String(grand.pid))
      setInterval(() => {}, 1000)
    `
    const leader = spawnProcess({
      program: process.execPath,
      args: ['--input-type=module', '-e', script],
      cwd: tempDir,
      stdio: 'ignore',
      detached: true
    })
    expect(leader.pid).toBeDefined()
    trackedPids.add(leader.pid!)

    await waitForCondition(() => existsSync(childPidFile))
    const grandPid = await readPidFile(childPidFile)
    expect(grandPid).not.toBeNull()
    trackedPids.add(grandPid!)
    expect(isPidAlive(leader.pid!)).toBe(true)
    expect(isPidAlive(grandPid!)).toBe(true)

    const killed = await terminateChildProcessTree(leader, 80)
    expect(killed).toBe(true)
    await waitForCondition(() => !isPidAlive(leader.pid!) && !isPidAlive(grandPid!), 3000)
    expect(isPidAlive(leader.pid!)).toBe(false)
    expect(isPidAlive(grandPid!)).toBe(false)
  })

  it('immediately terminates all active child process groups and stops polling on host-revoked in poll', async () => {
    const runId = randomUUID().replace(/.{12}$/, '000000000001')
    const hostId = randomUUID()
    const abortController = new AbortController()
    let allowRevoke = false

    const router = createMockFetchRouter((captured) => {
      if (captured.kind === 'poll') {
        if (allowRevoke) {
          return jsonResponse(403, {
            error: { code: 'host-revoked', message: 'Host revoked by administrator' }
          })
        }
        return jsonResponse(200, {
          job: { runId, agent: AGENT_CHOICE, contextToken: CONTEXT_TOKEN_A }
        })
      }
      return jsonResponse(200, { ok: true })
    })

    const { cwd, workerRoot, supervisorPath } = await setupWorkerSandbox(TEST_ENDPOINT, hostId)
    const runDir = join(workerRoot, hostId, runId)
    let supervisorPid: number | null = null
    let descendantPid: number | null = null

    const workerDone = runProjectWorker(cwd, false, {
      pollIntervalMs: 25,
      retryIntervalMs: 25,
      terminationGraceMs: 60,
      signal: abortController.signal,
      fetchImpl: router.fetchImpl,
      startRun: (c, d, j, e, opts) =>
        startWorkerRun(c, d, j, e, { ...opts, supervisorScript: supervisorPath })
    })
    workerAborters.push({ controller: abortController, done: workerDone })

    await waitForCondition(async () => {
      supervisorPid = await readPidFile(join(runDir, 'supervisor.pid'))
      descendantPid = await readPidFile(join(runDir, 'descendant.pid'))
      return supervisorPid !== null && descendantPid !== null
    })
    trackedPids.add(supervisorPid!)
    trackedPids.add(descendantPid!)
    expect(isPidAlive(supervisorPid!)).toBe(true)
    expect(isPidAlive(descendantPid!)).toBe(true)

    allowRevoke = true
    await workerDone

    expect(isPidAlive(supervisorPid!)).toBe(false)
    expect(isPidAlive(descendantPid!)).toBe(false)
    expect(
      router.requests
        .filter((r) => r.kind === 'fail')
        .map((r) => ({ runId: r.body.runId, evidence: r.body.evidence }))
    ).toEqual([
      {
        runId,
        evidence: 'Stopped locally after revocation: host-revoked'
      }
    ])
    const processJournal = parseJsonRecord(await readFile(join(runDir, 'process.json'), 'utf8'))
    expect(processJournal.pid).toBe(supervisorPid)
    expect(typeof processJournal.stoppedAt).toBe('string')
    const pollsAtStop = router.requests.filter((r) => r.kind === 'poll').length
    expect(pollsAtStop).toBeGreaterThanOrEqual(2)
    expect(router.requests.filter((r) => r.kind === 'poll').length).toBe(pollsAtStop)
  })

  it('kills revoked run tree on room-access-revoked during observe, reconciles cleanly, and continues polling next job', async () => {
    const revokedRunId = randomUUID().replace(/.{12}$/, '000000000001')
    const nextRunId = randomUUID().replace(/.{12}$/, '000000000002')
    const hostId = randomUUID()
    const abortController = new AbortController()
    let allowRevoke = false
    let completedNextRun = false
    let sentFailAckForRevokedRun = false

    const router = createMockFetchRouter((captured) => {
      if (captured.kind === 'poll') {
        if (completedNextRun) {
          abortController.abort()
          return jsonResponse(200, { job: null })
        }
        return jsonResponse(200, {
          job: {
            runId: sentFailAckForRevokedRun ? nextRunId : revokedRunId,
            agent: AGENT_CHOICE,
            contextToken: CONTEXT_TOKEN_A
          }
        })
      }
      if (captured.kind === 'observe') {
        if (captured.body.runId === revokedRunId && allowRevoke) {
          return jsonResponse(403, {
            error: {
              code: 'room-access-revoked',
              message: 'Room access revoked for user'
            }
          })
        }
        return jsonResponse(200, { ok: true })
      }
      if (captured.kind === 'fail' && captured.body.runId === revokedRunId) {
        sentFailAckForRevokedRun = true
        return jsonResponse(409, {
          error: { code: 'run-revoked', message: 'Run already closed as revoked' }
        })
      }
      if (captured.kind === 'complete' && captured.body.runId === nextRunId) {
        completedNextRun = true
        return jsonResponse(200, { ok: true })
      }
      return jsonResponse(200, { ok: true })
    })

    const { cwd, workerRoot, supervisorPath } = await setupWorkerSandbox(TEST_ENDPOINT, hostId)
    const revokedDir = join(workerRoot, hostId, revokedRunId)

    let supervisorPid: number | null = null
    let descendantPid: number | null = null
    const workerDone = runProjectWorker(cwd, false, {
      pollIntervalMs: 25,
      retryIntervalMs: 25,
      terminationGraceMs: 60,
      signal: abortController.signal,
      fetchImpl: router.fetchImpl,
      startRun: (c, d, j, e, opts) =>
        startWorkerRun(c, d, j, e, { ...opts, supervisorScript: supervisorPath })
    })
    workerAborters.push({ controller: abortController, done: workerDone })

    await waitForCondition(async () => {
      supervisorPid = await readPidFile(join(revokedDir, 'supervisor.pid'))
      descendantPid = await readPidFile(join(revokedDir, 'descendant.pid'))
      return supervisorPid !== null && descendantPid !== null
    })
    trackedPids.add(supervisorPid!)
    trackedPids.add(descendantPid!)
    expect(isPidAlive(supervisorPid!)).toBe(true)
    expect(isPidAlive(descendantPid!)).toBe(true)

    allowRevoke = true
    await workerDone

    expect(isPidAlive(supervisorPid!)).toBe(false)
    expect(isPidAlive(descendantPid!)).toBe(false)
    expect(sentFailAckForRevokedRun).toBe(true)
    expect(completedNextRun).toBe(true)
  })

  it('stops host on 200 hostStatus=revoked during settle and classifies heartbeat host/run revocations', async () => {
    const runId = randomUUID().replace(/.{12}$/, '000000000002')
    const hostId = randomUUID()
    const abortController = new AbortController()
    let pollSeenAfterRevoke = 0
    let settled = false

    const router = createMockFetchRouter((captured) => {
      if (captured.kind === 'poll') {
        if (settled) {
          pollSeenAfterRevoke += 1
        }
        return jsonResponse(200, {
          job: { runId, agent: AGENT_CHOICE, contextToken: CONTEXT_TOKEN_A }
        })
      }
      if (captured.kind === 'complete') {
        settled = true
        return jsonResponse(200, {
          ok: true,
          hostStatus: 'revoked',
          message: 'Host retired on settle'
        })
      }
      if (captured.kind === 'heartbeat') {
        if (captured.body.mode === 'run') {
          return jsonResponse(409, {
            error: { code: 'run-revoked', message: 'Run cancelled by owner' }
          })
        }
        return jsonResponse(403, { error: { code: 'forbidden', message: 'Host token invalid' } })
      }
      return jsonResponse(200, { ok: true })
    })

    const { cwd, supervisorPath } = await setupWorkerSandbox(TEST_ENDPOINT, hostId)
    const workerDone = runProjectWorker(cwd, false, {
      pollIntervalMs: 25,
      retryIntervalMs: 25,
      signal: abortController.signal,
      fetchImpl: router.fetchImpl,
      startRun: (c, d, j, e, opts) =>
        startWorkerRun(c, d, j, e, { ...opts, supervisorScript: supervisorPath })
    })
    workerAborters.push({ controller: abortController, done: workerDone })
    await workerDone

    expect(settled).toBe(true)
    expect(pollSeenAfterRevoke).toBe(0)

    const conn = {
      hostId,
      endpoint: TEST_ENDPOINT,
      token: TOKEN_A,
      workerId: randomUUID(),
      hostKind: 'cli' as const,
      dispatchProtocolV2: false
    }
    await expect(
      postWorkerControl(
        conn,
        { kind: 'heartbeat', runId, mode: 'run' },
        AbortSignal.timeout(5000),
        router.fetchImpl
      )
    ).rejects.toBeInstanceOf(RunRevoked)
    await expect(
      postWorkerControl(
        conn,
        { kind: 'heartbeat', mode: 'host' },
        AbortSignal.timeout(5000),
        router.fetchImpl
      )
    ).rejects.toBeInstanceOf(HostRevoked)
  })

  it('retains active run, sends no false stop-ack, and surfaces cleanup failure when tree stop fails', async () => {
    const runId = randomUUID().replace(/.{12}$/, '000000000001')
    const hostId = randomUUID()
    let phase: 'start' | 'abort-run' | 'verify-retained' | 'revoke-host' = 'start'
    let allowRealStop = false
    let realRunStop: (() => Promise<void>) | undefined
    let retainedActiveIdsOnRetry: unknown = null

    const router = createMockFetchRouter((captured) => {
      if (captured.kind === 'poll') {
        if (phase === 'start') {
          phase = 'abort-run'
          return jsonResponse(200, {
            job: { runId, agent: AGENT_CHOICE, contextToken: CONTEXT_TOKEN_A }
          })
        }
        if (phase === 'abort-run') {
          phase = 'verify-retained'
          return jsonResponse(200, {
            job: null,
            abortRunIds: [runId],
            revokedRuns: [{ runId, code: 'cancelled' }]
          })
        }
        if (phase === 'verify-retained') {
          retainedActiveIdsOnRetry = captured.body.activeRunIds
          phase = 'revoke-host'
          return jsonResponse(200, { job: null, abortRunIds: [runId] })
        }
        return jsonResponse(403, {
          error: { code: 'host-revoked', message: 'Host revoked while child stuck' }
        })
      }
      return jsonResponse(200, { ok: true })
    })

    const { cwd, supervisorPath } = await setupWorkerSandbox(TEST_ENDPOINT, hostId)
    const abortController = new AbortController()
    const workerDone = runProjectWorker(cwd, false, {
      pollIntervalMs: 15,
      retryIntervalMs: 15,
      terminationGraceMs: 50,
      signal: abortController.signal,
      fetchImpl: router.fetchImpl,
      startRun: (c, d, j, e, opts) => {
        const real = startWorkerRun(c, d, j, e, { ...opts, supervisorScript: supervisorPath })
        realRunStop = () => real.stop('Test cleanup')
        return {
          ...real,
          async stop(reason?: string) {
            if (!allowRealStop) {
              throw new Error('Simulated stuck descendant tree')
            }
            await real.stop(reason)
          }
        }
      }
    })
    cleanups.push(async () => {
      allowRealStop = true
      await realRunStop?.().catch(() => {})
    })

    await expect(workerDone).rejects.toThrow('Simulated stuck descendant tree')
    expect(retainedActiveIdsOnRetry).toEqual([runId])
    expect(router.requests.filter((r) => r.kind === 'fail')).toEqual([])
  })

  it('kills crash-orphaned process tree from process.json on startup and refuses stop-ack for unknown abortRunId', async () => {
    const hostId = randomUUID()
    const orphanRunId = randomUUID()
    const unknownRunId = randomUUID()
    const { base, cwd, workerRoot, supervisorPath } = await setupWorkerSandbox(
      TEST_ENDPOINT,
      hostId
    )

    const orphanDir = join(workerRoot, hostId, orphanRunId)
    await mkdir(orphanDir, { recursive: true })
    const grandPidFile = join(base, 'orphan-grandchild.pid')
    const orphanScript = `
      import { spawn } from 'node:child_process'
      import { writeFileSync } from 'node:fs'
      process.on('SIGTERM', () => {})
      const grand = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: 'ignore' })
      writeFileSync(${JSON.stringify(grandPidFile)}, String(grand.pid))
      setInterval(() => {}, 1000)
    `
    const orphanLeader = spawnProcess({
      program: process.execPath,
      args: ['--input-type=module', '-e', orphanScript],
      cwd,
      stdio: 'ignore',
      detached: true
    })
    orphanLeader.unref()
    trackedPids.add(orphanLeader.pid!)
    await waitForCondition(() => existsSync(grandPidFile))
    const orphanGrandPid = (await readPidFile(grandPidFile))!
    trackedPids.add(orphanGrandPid)

    await writeJournal(
      join(orphanDir, 'process.json'),
      {
        runId: orphanRunId,
        hostId,
        pid: orphanLeader.pid!,
        pgid: process.platform === 'win32' ? null : orphanLeader.pid!,
        platform: process.platform,
        // ast-grep-ignore: test-no-wall-clock -- process journal compares startedAt against real OS boot time (Date.now() - os.uptime())
        startedAt: new Date().toISOString()
      },
      true
    )

    const abortController = new AbortController()
    let orphanKilledBeforeFirstPoll = false
    let pollCount = 0
    const router = createMockFetchRouter((captured) => {
      if (captured.kind === 'poll') {
        pollCount += 1
        if (pollCount === 1) {
          orphanKilledBeforeFirstPoll =
            !isPidAlive(orphanLeader.pid!) && !isPidAlive(orphanGrandPid)
          return jsonResponse(200, {
            job: null,
            abortRunIds: [unknownRunId, orphanRunId],
            revokedRuns: [
              { runId: unknownRunId, code: 'cancelled' },
              { runId: orphanRunId, code: 'room-access-revoked' }
            ]
          })
        }
        abortController.abort()
        return jsonResponse(200, { job: null })
      }
      return jsonResponse(200, { ok: true })
    })

    const workerDone = runProjectWorker(cwd, false, {
      pollIntervalMs: 15,
      retryIntervalMs: 15,
      terminationGraceMs: 60,
      signal: abortController.signal,
      fetchImpl: router.fetchImpl,
      startRun: (c, d, j, e, opts) =>
        startWorkerRun(c, d, j, e, { ...opts, supervisorScript: supervisorPath })
    })
    workerAborters.push({ controller: abortController, done: workerDone })
    await workerDone

    expect(orphanKilledBeforeFirstPoll).toBe(true)
    const updatedJournal = parseJsonRecord(await readFile(join(orphanDir, 'process.json'), 'utf8'))
    expect(typeof updatedJournal.stoppedAt).toBe('string')

    const failAcks = router.requests.filter((r) => r.kind === 'fail')
    expect(failAcks.map((r) => ({ runId: r.body.runId, evidence: r.body.evidence }))).toEqual([
      {
        runId: orphanRunId,
        evidence: 'Stopped locally after revocation: room-access-revoked'
      }
    ])
  })
})
