import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { SubjectSchema } from '@orca-cloud/project-assistant-contract'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createProjectAssistantLocalSyncBridge } from '../../preload/api/project-assistant-bridge'
import { PROJECT_ASSISTANT_IPC } from '../../shared/project-assistant-ipc'
import { createDesktopExecutionHost, type DesktopExecutionHost } from './desktop-execution-host'
import type * as Runner from './desktop-execution-host-runner'
import { registerLocalSyncIpcHandler } from './local-sync-ipc-handler'
import { createWorkspaceLocalProjectSync } from './workspace-local-project-sync'

const mocks = vi.hoisted(() => ({
  supervisorPath: '',
  failNextStopCount: 0
}))

vi.mock('../host/safe-storage-availability', () => ({
  guardedSafeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`enc:${value}`, 'utf8'),
    decryptString: (buffer: Buffer) => buffer.toString('utf8').slice(4)
  }
}))

vi.mock('../../shared/shell/command-resolution/node-cli-command-async-resolution', () => ({
  resolveExecutableCommandAsync: vi.fn(async (cmd: string) =>
    cmd === 'codex' ? '/usr/local/bin/codex' : null
  )
}))

vi.mock('./desktop-execution-host-runner', async (importOriginal) => {
  const actual = await importOriginal<typeof Runner>()
  return {
    ...actual,
    resolveSupervisorScriptPath: async () => mocks.supervisorPath,
    async startDesktopWorkerRun(input: Parameters<typeof actual.startDesktopWorkerRun>[0]) {
      const started = await actual.startDesktopWorkerRun(input)
      return {
        ...started,
        async stop(reason?: string, options?: { graceful?: boolean }) {
          if (mocks.failNextStopCount > 0) {
            mocks.failNextStopCount -= 1
            throw new Error('Simulated stuck desktop child tree')
          }
          await started.stop(reason, options)
        }
      }
    }
  }
})

const SERVICE_KEY = 'a'.repeat(64)
const SUBJECT = SubjectSchema.parse('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
const API_ORIGIN = 'https://assistant.example.test'
const ENDPOINT = `${API_ORIGIN}/v1/project-assistant/execution-host`
const TOKEN_1 = '1'.repeat(64)
const TOKEN_2 = '2'.repeat(64)

// Stands in for the real supervisor: records SIGTERM so the graceful stop path is observable.
const SUPERVISOR_STUB = `
const { writeFileSync } = require('node:fs')
process.on('SIGTERM', () => { writeFileSync('sigterm', ''); process.exit(0) })
writeFileSync('supervisor.pid', String(process.pid))
setInterval(() => {}, 1000)
`

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 8000) {
  await vi.waitFor(
    async () => {
      expect(await predicate()).toBe(true)
    },
    { timeout: timeoutMs, interval: 20 }
  )
}

type Captured = { kind: string; auth: string | null; body: Record<string, unknown> }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseJsonRecord(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text)
  return isRecord(parsed) ? parsed : {}
}

describe('desktop execution host revocation of a real run', () => {
  const hosts: DesktopExecutionHost[] = []
  const cleanups: (() => Promise<void>)[] = []
  const trackedPids = new Set<number>()

  afterEach(async () => {
    mocks.failNextStopCount = 0
    vi.unstubAllGlobals()
    hosts.splice(0).forEach((host) => host.dispose())
    for (const pid of trackedPids) {
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {}
      try {
        process.kill(pid, 'SIGKILL')
      } catch {}
    }
    trackedPids.clear()
    for (const cleanup of cleanups.splice(0)) {
      await cleanup()
    }
  })

  function createBridgeMock(hostIds: { first: string; second: string }) {
    let pairCalls = 0
    const pairExecutionHost = vi.fn(async () => {
      pairCalls += 1
      return {
        kind: 'ok' as const,
        value: {
          hostId: pairCalls === 1 ? hostIds.first : hostIds.second,
          token: pairCalls === 1 ? TOKEN_1 : TOKEN_2,
          endpoint: ENDPOINT
        }
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial ProjectAssistantBridge test double implements only the methods DesktopExecutionHost calls
    const bridge: Parameters<typeof createDesktopExecutionHost>[0]['client']['bridge'] = {
      getSession: vi.fn(async () => ({
        kind: 'ok' as const,
        value: { kind: 'signed-in' as const, subject: SUBJECT, label: 'User' }
      })),
      pairExecutionHost
    } as never
    return { bridge, pairExecutionHost }
  }

  async function startRun(respond: (req: Captured, runId: string) => [number, unknown]) {
    const dir = await mkdtemp(path.join(tmpdir(), 'orca-desktop-host-rev-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    mocks.supervisorPath = path.join(dir, 'supervisor-stub.cjs')
    await writeFile(mocks.supervisorPath, SUPERVISOR_STUB)
    const projectId = randomUUID()
    const runId = randomUUID()
    const hostId1 = randomUUID()
    const hostId2 = randomUUID()
    const repoId = randomUUID()
    const requests: Captured[] = []
    const fetchStub: typeof fetch = async (_input, init) => {
      const body = parseJsonRecord(String(init?.body ?? '{}'))
      const auth = new Headers(init?.headers).get('Authorization')
      const req = { kind: String(body.kind), auth, body }
      requests.push(req)
      const [status, payload] = respond(req, runId)
      return new Response(JSON.stringify(payload), { status })
    }
    vi.stubGlobal('fetch', fetchStub)
    const { bridge, pairExecutionHost } = createBridgeMock({ first: hostId1, second: hostId2 })
    const host = createDesktopExecutionHost({
      client: { bridge },
      apiOrigin: API_ORIGIN,
      serviceKey: SERVICE_KEY,
      userDataPath: dir,
      getReadyRepositories: async () => [{ cloudRepositoryId: repoId, localPath: dir }]
    })
    hosts.push(host)
    await host.ensureHostForProject(projectId)
    const pidFile = path.join(dir, 'supervisor.pid')
    await waitFor(() => existsSync(pidFile))
    const pid = Number.parseInt(await readFile(pidFile, 'utf8'), 10)
    trackedPids.add(pid)
    return {
      host,
      bridge,
      pairExecutionHost,
      hostId1,
      hostId2,
      repoId,
      projectId,
      runId,
      requests,
      dir,
      pid
    }
  }

  const job = (runId: string) => ({ runId, agent: 'codex', contextToken: 'c'.repeat(64) })

  it('stops a revoked run, acks the stop, updates process.json, and stops listing it as active', async () => {
    let revoked = false
    const run = await startRun((req, runId) => {
      if (req.kind !== 'poll') {
        return [200, { ack: true }]
      }
      if (!revoked) {
        return [200, { job: job(runId) }]
      }
      const active = Array.isArray(req.body.activeRunIds) ? req.body.activeRunIds : []
      return [
        200,
        active.includes(runId)
          ? {
              job: null,
              abortRunIds: [runId],
              revokedRuns: [{ runId, code: 'room-access-revoked' }]
            }
          : { job: null }
      ]
    })
    revoked = true
    run.host.notifyRepositoriesChanged(run.projectId)
    await waitFor(() => run.requests.some((req) => req.kind === 'fail'))

    expect(isPidAlive(run.pid)).toBe(false)
    if (process.platform !== 'win32') {
      expect(existsSync(path.join(run.dir, 'sigterm'))).toBe(true)
    }
    const processJournalPath = path.join(
      run.dir,
      'project-assistant',
      SERVICE_KEY,
      'worker-runs',
      run.hostId1,
      run.runId,
      'process.json'
    )
    const processJournal = parseJsonRecord(await readFile(processJournalPath, 'utf8'))
    expect(processJournal.pid).toBe(run.pid)
    expect(typeof processJournal.stoppedAt).toBe('string')

    expect(run.requests.filter((req) => req.kind === 'fail').map((req) => req.body)).toEqual([
      expect.objectContaining({
        runId: run.runId,
        evidence: 'Stopped locally after revocation: room-access-revoked'
      })
    ])
    const pollsBefore = run.requests.filter((req) => req.kind === 'poll').length
    run.host.notifyRepositoriesChanged(run.projectId)
    await waitFor(() => run.requests.filter((req) => req.kind === 'poll').length > pollsBefore)
    expect(run.requests.findLast((req) => req.kind === 'poll')?.body.activeRunIds).toEqual([])
  })

  it('stops active tree, sends final fail stop-ack before token eviction, persists tombstone across restart, and re-pairs only on explicit reenableHost', async () => {
    let revoked = false
    const run = await startRun((req, runId) => {
      if (req.kind === 'poll' && !revoked) {
        return [200, { job: job(runId) }]
      }
      if (req.kind === 'poll' && req.auth === `Bearer ${TOKEN_2}`) {
        return [200, { job: null }]
      }
      return [403, { error: { code: 'host-revoked', message: 'Execution host revoked' } }]
    })

    revoked = true
    run.host.notifyRepositoriesChanged(run.projectId)
    await waitFor(
      async () =>
        !isPidAlive(run.pid) && (await run.host.getHostStatus(run.projectId)).revoked === true
    )

    const failRequests = run.requests.filter((req) => req.kind === 'fail')
    expect(failRequests).toHaveLength(1)
    expect(failRequests[0]?.auth).toBe(`Bearer ${TOKEN_1}`)
    expect(failRequests[0]?.body).toEqual(
      expect.objectContaining({
        runId: run.runId,
        evidence: 'Stopped locally after revocation: host-revoked'
      })
    )

    const revokedStatus = await run.host.getHostStatus(run.projectId)
    expect(revokedStatus).toEqual(
      expect.objectContaining({
        status: 'error',
        revoked: true,
        hostId: null,
        error: 'Execution host revoked'
      })
    )

    // Auto-re-pairing via ensureHostForProject or mobile resolvePairingHost is blocked.
    expect(await run.host.ensureHostForProject(run.projectId)).toBeNull()
    expect(
      await run.host.resolvePairingHost({
        apiOrigin: API_ORIGIN,
        projectId: run.projectId,
        expectedSubject: SUBJECT
      })
    ).toEqual({
      status: 'unavailable',
      reason: 'Execution host revoked'
    })
    expect(run.pairExecutionHost).toHaveBeenCalledTimes(1)

    // Simulate app restart against the same encrypted store directory.
    run.host.dispose()
    const hostAfterRestart = createDesktopExecutionHost({
      client: { bridge: run.bridge },
      apiOrigin: API_ORIGIN,
      serviceKey: SERVICE_KEY,
      userDataPath: run.dir,
      getReadyRepositories: async () => [{ cloudRepositoryId: run.repoId, localPath: run.dir }]
    })
    hosts.push(hostAfterRestart)

    expect(await hostAfterRestart.getHostStatus(run.projectId)).toEqual(
      expect.objectContaining({
        status: 'error',
        revoked: true,
        hostId: null,
        error: 'Execution host revoked'
      })
    )
    expect(await hostAfterRestart.ensureHostForProject(run.projectId)).toBeNull()
    expect(
      await hostAfterRestart.resolvePairingHost({
        apiOrigin: API_ORIGIN,
        projectId: run.projectId,
        expectedSubject: SUBJECT
      })
    ).toEqual({
      status: 'unavailable',
      reason: 'Execution host revoked'
    })
    expect(run.pairExecutionHost).toHaveBeenCalledTimes(1)

    // Explicit user re-enable wired through preload -> IPC -> WorkspaceLocalProjectSync -> host.
    const localProjectSync = createWorkspaceLocalProjectSync({
      userDataPath: run.dir,
      store: {
        getProjects: () => [],
        getProject: () => undefined,
        createProject: () => {
          throw new Error('unused')
        },
        updateProject: () => null,
        getRepos: () => [],
        getRepo: () => undefined,
        getProjectHostSetups: () => [],
        readRepoRemoteUrl: async () => null,
        pathExists: async () => false
      },
      getActiveAccount: async () => ({ apiOrigin: API_ORIGIN, subject: SUBJECT })
    })
    let ipcHandler: ((name: unknown, raw: unknown) => Promise<unknown>) | null = null
    type StubIpcEvent = Parameters<
      Parameters<typeof registerLocalSyncIpcHandler>[0]['permitted']
    >[0]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub Electron invoke event passed to permitted: () => true which ignores event properties
    const stubIpcEvent: StubIpcEvent = {} as never
    const disposeIpc = registerLocalSyncIpcHandler({
      ipcMain: {
        handle: (_channel, listener) => {
          ipcHandler = async (name, raw) => await listener(stubIpcEvent, name, raw)
        },
        removeHandler: () => {
          ipcHandler = null
        }
      },
      localSync: {
        ...localProjectSync,
        manageRepositories: async () => ({ kind: 'error', code: 'unavailable' }),
        getHostStatus: ({ cloudProjectId }) => hostAfterRestart.getHostStatus(cloudProjectId)
      },
      permitted: () => true
    })
    cleanups.push(async () => disposeIpc())
    const preloadLocalSync = createProjectAssistantLocalSyncBridge({
      invoke: async (channel, ...args) => {
        expect(channel).toBe(PROJECT_ASSISTANT_IPC.localSync)
        return await ipcHandler!(args[0], args[1])
      }
    })

    const reenabled = await preloadLocalSync.reenableHost({ cloudProjectId: run.projectId })
    expect(reenabled).toEqual(
      expect.objectContaining({
        status: 'ready',
        hostId: run.hostId2,
        error: null
      })
    )
    expect(reenabled.revoked).toBeUndefined()
    expect(run.pairExecutionHost).toHaveBeenCalledTimes(2)
    await waitFor(() => run.requests.some((req) => req.auth === `Bearer ${TOKEN_2}`))
  })

  it('retains active run, keeps credential intact, and sends no false stop-ack when process tree stop fails', async () => {
    let phase: 'running' | 'host-revoke' = 'running'
    const run = await startRun((req, runId) => {
      if (req.kind !== 'poll') {
        return [200, { ack: true }]
      }
      if (phase === 'running') {
        return [200, { job: job(runId) }]
      }
      return [403, { error: { code: 'host-revoked', message: 'Revoked while stop fails' } }]
    })

    // Fail the first host-revocation stop attempt; credential must NOT be cleared or acked.
    mocks.failNextStopCount = 1
    phase = 'host-revoke'
    const pollsBeforeFailure = run.requests.filter((req) => req.kind === 'poll').length
    run.host.notifyRepositoriesChanged(run.projectId)
    await waitFor(
      () =>
        run.requests.filter((req) => req.kind === 'poll').length > pollsBeforeFailure &&
        mocks.failNextStopCount === 0
    )

    expect(isPidAlive(run.pid)).toBe(true)
    expect(run.requests.filter((req) => req.kind === 'fail')).toEqual([])
    const statusWhileStuck = await run.host.getHostStatus(run.projectId)
    expect(statusWhileStuck.hostId).toBe(run.hostId1)
    expect(statusWhileStuck.revoked).toBeUndefined()

    // On the next poll retry (~2s activePollIntervalMs), stop succeeds, sends final stop-ack, and tombstones.
    await waitFor(
      async () =>
        !isPidAlive(run.pid) && (await run.host.getHostStatus(run.projectId)).revoked === true
    )
    const lastPollBeforeStop = run.requests.findLast((req) => req.kind === 'poll')
    expect(lastPollBeforeStop?.auth).toBe(`Bearer ${TOKEN_1}`)
    expect(lastPollBeforeStop?.body.activeRunIds).toEqual([run.runId])
    expect(run.requests.filter((req) => req.kind === 'fail')).toHaveLength(1)
  })

  it('kills crash-orphaned process tree from process.json on startup and sends no stop-ack for unknown abortRunId', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'orca-desktop-host-orphan-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    mocks.supervisorPath = path.join(dir, 'supervisor-stub.cjs')
    await writeFile(mocks.supervisorPath, SUPERVISOR_STUB)

    const projectId = randomUUID()
    const hostId = randomUUID()
    const orphanRunId = randomUUID()
    const unknownRunId = randomUUID()
    const repoId = randomUUID()

    // Spawn a real detached orphan process group (leader + grandchild) before host startup.
    const grandPidFile = path.join(dir, 'orphan-grand.pid')
    const orphanScript = `
      const { spawn } = require('node:child_process')
      const { writeFileSync } = require('node:fs')
      process.on('SIGTERM', () => {})
      const grand = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: 'ignore' })
      writeFileSync(${JSON.stringify(grandPidFile)}, String(grand.pid))
      setInterval(() => {}, 1000)
    `
    const orphanLeader = spawnProcess({
      program: process.execPath,
      args: ['-e', orphanScript],
      cwd: dir,
      stdio: 'ignore',
      detached: true
    })
    orphanLeader.unref()
    trackedPids.add(orphanLeader.pid!)
    await waitFor(() => existsSync(grandPidFile))
    const orphanGrandPid = Number.parseInt(await readFile(grandPidFile, 'utf8'), 10)
    trackedPids.add(orphanGrandPid)

    const orphanDir = path.join(
      dir,
      'project-assistant',
      SERVICE_KEY,
      'worker-runs',
      hostId,
      orphanRunId
    )
    await mkdir(orphanDir, { recursive: true })
    await writeFile(
      path.join(orphanDir, 'process.json'),
      JSON.stringify({
        runId: orphanRunId,
        hostId,
        pid: orphanLeader.pid!,
        pgid: process.platform === 'win32' ? null : orphanLeader.pid!,
        platform: process.platform,
        // ast-grep-ignore: test-no-wall-clock -- process journal compares startedAt against real OS boot time (Date.now() - os.uptime())
        startedAt: new Date().toISOString()
      }),
      'utf8'
    )

    const requests: Captured[] = []
    let orphanDeadAtFirstPoll = false
    let pollCount = 0
    const fetchStub: typeof fetch = async (_input, init) => {
      const body = parseJsonRecord(String(init?.body ?? '{}'))
      const auth = new Headers(init?.headers).get('Authorization')
      requests.push({ kind: String(body.kind), auth, body })
      if (body.kind === 'poll') {
        pollCount += 1
        if (pollCount === 1) {
          orphanDeadAtFirstPoll = !isPidAlive(orphanLeader.pid!) && !isPidAlive(orphanGrandPid)
          return new Response(
            JSON.stringify({
              job: null,
              abortRunIds: [unknownRunId, orphanRunId],
              revokedRuns: [
                { runId: unknownRunId, code: 'cancelled' },
                { runId: orphanRunId, code: 'room-access-revoked' }
              ]
            }),
            { status: 200 }
          )
        }
        return new Response(JSON.stringify({ job: null }), { status: 200 })
      }
      return new Response(JSON.stringify({ ack: true }), { status: 200 })
    }
    vi.stubGlobal('fetch', fetchStub)

    const { bridge } = createBridgeMock({ first: hostId, second: randomUUID() })
    const host = createDesktopExecutionHost({
      client: { bridge },
      apiOrigin: API_ORIGIN,
      serviceKey: SERVICE_KEY,
      userDataPath: dir,
      getReadyRepositories: async () => [{ cloudRepositoryId: repoId, localPath: dir }]
    })
    hosts.push(host)
    await host.ensureHostForProject(projectId)
    await waitFor(() => requests.some((req) => req.kind === 'fail'))

    expect(orphanDeadAtFirstPoll).toBe(true)
    const reconciledJournal = parseJsonRecord(
      await readFile(path.join(orphanDir, 'process.json'), 'utf8')
    )
    expect(typeof reconciledJournal.stoppedAt).toBe('string')

    expect(
      requests
        .filter((req) => req.kind === 'fail')
        .map((req) => ({ runId: req.body.runId, evidence: req.body.evidence }))
    ).toEqual([
      {
        runId: orphanRunId,
        evidence: 'Stopped locally after revocation: room-access-revoked'
      }
    ])
  })
})
