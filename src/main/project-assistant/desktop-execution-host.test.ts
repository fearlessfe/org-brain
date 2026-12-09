import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type * as ProcessHost from '@orca/process-host'
import { SubjectSchema } from '@orca-cloud/project-assistant-contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicSession } from './client-protocol'
import { createDesktopExecutionHost } from './desktop-execution-host'
import type { ReadyWorkspaceRepository } from './workspace-local-project-sync'

const mocks = vi.hoisted(() => ({
  installedCommands: new Set<string>(['codex', 'claude']),
  spawnProcess: vi.fn(),
  forceTerminateProcessTree: vi.fn(async () => true),
  posixProcessGroupQuiet: vi.fn(async () => true)
}))

vi.mock('../host/safe-storage-availability', () => ({
  guardedSafeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (v: string) =>
      Buffer.from(`enc:${Buffer.from(v, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (b: Buffer) => {
      const text = b.toString('utf8')
      if (!text.startsWith('enc:')) {
        throw new Error('corrupt ciphertext')
      }
      return Buffer.from(text.slice(4), 'base64').toString('utf8')
    }
  }
}))
vi.mock('../../shared/shell/command-resolution/node-cli-command-async-resolution', () => ({
  resolveExecutableCommandAsync: vi.fn(async (cmd: string) =>
    mocks.installedCommands.has(cmd) ? `/usr/local/bin/${cmd}` : null
  )
}))
vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  spawnProcess: mocks.spawnProcess
}))
vi.mock('@orca/process-host/process-tree-termination', () => ({
  forceTerminateProcessTree: mocks.forceTerminateProcessTree,
  posixProcessGroupQuiet: mocks.posixProcessGroupQuiet
}))

const SERVICE_KEY = 'a'.repeat(64)
const PROJECT_ID = '11111111-1111-4111-8111-111111111111'
const REPO_ID_1 = '22222222-2222-4222-8222-222222222222'
const RUN_ID_1 = '44444444-4444-4444-8444-444444444444'
const CONTEXT_TOKEN = 'c'.repeat(64)
const SUBJECT_A = SubjectSchema.parse('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
const SUBJECT_B = SubjectSchema.parse('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')
const HOST_ID_A = 'aaaaaaaa-1111-4111-8111-111111111111'
const HOST_ID_B = 'bbbbbbbb-2222-4222-8222-222222222222'
const HOST_ID_A2 = 'aaaaaaaa-3333-4333-8333-333333333333'
const TOKEN_A = '1'.repeat(64)
const TOKEN_B = '2'.repeat(64)
const TOKEN_A2 = '3'.repeat(64)
const API_ORIGIN = 'https://assistant.example.test'
const ENDPOINT = `${API_ORIGIN}/v1/execution-host`

type FakeChild = EventEmitter & {
  pid: number
  exitCode: number | null
  signalCode: NodeJS.Signals | null
  stdin: { on: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> }
  finish(code?: number): void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseJsonRecord(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text)
  return isRecord(parsed) ? parsed : {}
}

function createFakeChild(onStdinEnd?: (payload: string) => void): FakeChild {
  const exitCode: number | null = null
  const signalCode: NodeJS.Signals | null = null
  const child: FakeChild = Object.assign(new EventEmitter(), {
    pid: 4242,
    exitCode,
    signalCode,
    stdin: {
      on: vi.fn(),
      end: vi.fn((chunk?: string) => {
        if (chunk) {
          onStdinEnd?.(chunk)
        }
      })
    },
    finish(code = 0) {
      child.exitCode = code
      child.emit('exit', code, null)
    }
  })
  return child
}

function createFakeClient(initialSession: PublicSession) {
  let session = initialSession
  const listeners = new Set<(next: PublicSession) => void>()
  const bridge = {
    getSession: vi.fn(async () => ({ kind: 'ok' as const, value: session })),
    onSessionChanged: vi.fn((listener: (next: PublicSession) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }),
    pairExecutionHost: vi.fn()
  }
  type ClientBridge = Parameters<typeof createDesktopExecutionHost>[0]['client']['bridge']
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial ProjectAssistantBridge test double implements only the methods DesktopExecutionHost calls
  const clientBridge: ClientBridge = bridge as never
  return {
    client: { bridge: clientBridge },
    bridge,
    emitSession(next: PublicSession) {
      session = next
      for (const listener of listeners) {
        listener(next)
      }
    }
  }
}

async function flushUntil(predicate: () => Promise<boolean> | boolean): Promise<void> {
  for (let i = 0; i < 2_000; i += 1) {
    if (await predicate()) {
      return
    }
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  throw new Error('Timed out waiting for async I/O completion')
}

describe('desktop execution host', () => {
  let tempDir: string

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.clearAllMocks()
    mocks.installedCommands = new Set(['codex', 'claude'])
    tempDir = await mkdtemp(path.join(tmpdir(), 'orca-exec-host-test-'))
  })

  afterEach(async () => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
    await rm(tempDir, { recursive: true, force: true })
  })

  it('persists encrypted credentials isolated per (apiOrigin, subject, projectId) across restarts', async () => {
    const client = createFakeClient({ kind: 'signed-in', subject: SUBJECT_A, email: 'a@e.test' })
    client.bridge.pairExecutionHost
      .mockResolvedValueOnce({
        kind: 'ok',
        value: { hostId: HOST_ID_A, token: TOKEN_A, endpoint: ENDPOINT }
      })
      .mockResolvedValueOnce({
        kind: 'ok',
        value: { hostId: HOST_ID_B, token: TOKEN_B, endpoint: ENDPOINT }
      })

    const authHeaders: (string | null)[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        authHeaders.push(new Headers(init?.headers).get('Authorization'))
        return new Response(JSON.stringify({ job: null }), { status: 200 })
      })
    )

    const repo = { cloudRepositoryId: REPO_ID_1, localPath: path.join(tempDir, 'acme-repo') }
    const host1 = createDesktopExecutionHost({
      client: client.client,
      apiOrigin: API_ORIGIN,
      serviceKey: SERVICE_KEY,
      userDataPath: tempDir,
      getReadyRepositories: async ({ subject }) => (subject === SUBJECT_A ? [repo] : [])
    })
    expect(await host1.ensureHostForProject(PROJECT_ID)).toEqual({ hostId: HOST_ID_A })
    await vi.advanceTimersByTimeAsync(0)
    await flushUntil(() => authHeaders.length >= 1)
    expect(authHeaders[0]).toBe(`Bearer ${TOKEN_A}`)

    const credFile = path.join(
      tempDir,
      'project-assistant',
      SERVICE_KEY,
      'execution-hosts.json.enc'
    )
    expect(await readFile(credFile, 'utf8')).not.toContain(TOKEN_A)
    host1.dispose()

    const host2 = createDesktopExecutionHost({
      client: client.client,
      apiOrigin: API_ORIGIN,
      serviceKey: SERVICE_KEY,
      userDataPath: tempDir,
      getReadyRepositories: async () => [repo]
    })
    expect(await host2.ensureHostForProject(PROJECT_ID)).toEqual({ hostId: HOST_ID_A })
    expect(client.bridge.pairExecutionHost).toHaveBeenCalledTimes(1)

    client.emitSession({ kind: 'signed-in', subject: SUBJECT_B, email: 'b@e.test' })
    expect(await host2.ensureHostForProject(PROJECT_ID)).toEqual({ hostId: HOST_ID_B })
    expect(client.bridge.pairExecutionHost).toHaveBeenCalledTimes(2)
    host2.dispose()
  })

  it('aborts in-flight requests, terminates active runs, and stops polling on sign-out', async () => {
    const client = createFakeClient({ kind: 'signed-in', subject: SUBJECT_A, email: 'a@e.test' })
    client.bridge.pairExecutionHost.mockResolvedValue({
      kind: 'ok',
      value: { hostId: HOST_ID_A, token: TOKEN_A, endpoint: ENDPOINT }
    })

    const child = createFakeChild()
    mocks.spawnProcess.mockReturnValue(child)
    mocks.forceTerminateProcessTree.mockImplementation(async () => {
      child.finish(1)
      return true
    })

    let pollCount = 0
    let inFlightSignal: AbortSignal | undefined
    const fetchMock = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
      pollCount += 1
      if (pollCount === 1) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              job: { runId: RUN_ID_1, agent: 'codex', contextToken: CONTEXT_TOKEN }
            }),
            { status: 200 }
          )
        )
      }
      return new Promise<Response>((_resolve, reject) => {
        inFlightSignal = init?.signal ?? undefined
        inFlightSignal?.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError'))
        )
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const host = createDesktopExecutionHost({
      client: client.client,
      apiOrigin: API_ORIGIN,
      serviceKey: SERVICE_KEY,
      userDataPath: tempDir,
      getReadyRepositories: async () => [{ cloudRepositoryId: REPO_ID_1, localPath: tempDir }]
    })
    await host.ensureHostForProject(PROJECT_ID)
    await vi.advanceTimersByTimeAsync(0)
    await flushUntil(() => mocks.spawnProcess.mock.calls.length === 1)

    await vi.advanceTimersByTimeAsync(2_000)
    await flushUntil(() => inFlightSignal !== undefined)
    expect(inFlightSignal?.aborted).toBe(false)

    client.emitSession({ kind: 'signed-out' })
    expect(inFlightSignal?.aborted).toBe(true)
    expect(mocks.forceTerminateProcessTree).toHaveBeenCalledWith(child)
    expect((await host.getHostStatus(PROJECT_ID)).status).toBe('signed-out')

    const callsAtSignOut = fetchMock.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetchMock.mock.calls.length).toBe(callsAtSignOut)
    host.dispose()
  })

  it('gates agents when no local repo is ready and executes + settles a returned job once ready', async () => {
    mocks.installedCommands = new Set(['codex', 'kimi', 'agy'])
    const client = createFakeClient({ kind: 'signed-in', subject: SUBJECT_A, email: 'a@e.test' })
    client.bridge.pairExecutionHost.mockResolvedValue({
      kind: 'ok',
      value: { hostId: HOST_ID_A, token: TOKEN_A, endpoint: ENDPOINT }
    })

    let readyRepos: ReadyWorkspaceRepository[] = []
    const repoPath = path.join(tempDir, 'ready-repo')
    const spawnedChildren: FakeChild[] = []
    let spawnedInput: Record<string, unknown> | null = null
    mocks.spawnProcess.mockImplementation(() => {
      const child = createFakeChild((payload) => {
        spawnedInput = JSON.parse(payload)
      })
      spawnedChildren.push(child)
      return child
    })

    const requests: Record<string, unknown>[] = []
    let settled = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = parseJsonRecord(String(init?.body ?? '{}'))
        requests.push(body)
        if (body.kind === 'complete') {
          settled = true
        }
        if (body.kind !== 'poll') {
          return new Response(JSON.stringify({ ok: true }), { status: 200 })
        }
        const job =
          readyRepos.length > 0 && !settled
            ? { runId: RUN_ID_1, agent: 'codex', contextToken: CONTEXT_TOKEN }
            : null
        return new Response(JSON.stringify({ job }), { status: 200 })
      })
    )

    const host = createDesktopExecutionHost({
      client: client.client,
      apiOrigin: API_ORIGIN,
      serviceKey: SERVICE_KEY,
      userDataPath: tempDir,
      getReadyRepositories: async () => readyRepos
    })
    await host.ensureHostForProject(PROJECT_ID)
    await vi.advanceTimersByTimeAsync(0)
    await flushUntil(() => requests.length >= 1)
    expect(requests[0]).toEqual(
      expect.objectContaining({
        kind: 'poll',
        capabilities: expect.objectContaining({ agents: [], readyRepositoryIds: [] })
      })
    )
    expect(requests[0]).not.toHaveProperty('roomStageAgents')
    expect(requests[0]?.capabilities).not.toHaveProperty('rework')

    readyRepos = [{ cloudRepositoryId: REPO_ID_1, localPath: repoPath }]
    host.notifyRepositoriesChanged(PROJECT_ID)
    await vi.advanceTimersByTimeAsync(0)
    await flushUntil(() => spawnedInput !== null)
    expect(requests[1]).toEqual(
      expect.objectContaining({
        kind: 'poll',
        roomStageAgents: ['codex', 'kimi', 'agy'],
        capabilities: expect.objectContaining({
          agents: ['codex', 'kimi'],
          rework: true,
          readyRepositoryIds: [REPO_ID_1]
        })
      })
    )
    expect(spawnedInput).toEqual(
      expect.objectContaining({
        cwd: repoPath,
        endpoint: `${API_ORIGIN}/v1/execution-context/mcp`,
        job: expect.objectContaining({ runId: RUN_ID_1, agent: 'codex' })
      })
    )

    const journalDir = String(spawnedInput?.['journal'])
    await writeFile(path.join(journalDir, 'started.json'), JSON.stringify({ pid: 4242 }))
    await writeFile(path.join(journalDir, 'heartbeat'), '1')
    await vi.advanceTimersByTimeAsync(2_000)
    await flushUntil(() => requests.some((entry) => entry.kind === 'observe'))
    expect(requests).toContainEqual(
      expect.objectContaining({ kind: 'observe', runId: RUN_ID_1, verdict: 'live' })
    )

    await writeFile(
      path.join(journalDir, 'result.json'),
      JSON.stringify({ kind: 'complete', artifact: 'PR #42', evidence: 'pnpm test passed' })
    )
    spawnedChildren[0]?.finish(0)
    await vi.advanceTimersByTimeAsync(2_000)
    await flushUntil(() => settled)
    expect(requests).toContainEqual(
      expect.objectContaining({
        kind: 'complete',
        runId: RUN_ID_1,
        artifact: 'PR #42',
        evidence: 'pnpm test passed'
      })
    )
    host.dispose()
  })

  it('evicts stale credentials on 404 poll rejection and re-pairs cleanly', async () => {
    const client = createFakeClient({ kind: 'signed-in', subject: SUBJECT_A, email: 'a@e.test' })
    client.bridge.pairExecutionHost
      .mockResolvedValueOnce({
        kind: 'ok',
        value: { hostId: HOST_ID_A, token: TOKEN_A, endpoint: ENDPOINT }
      })
      .mockResolvedValueOnce({
        kind: 'ok',
        value: { hostId: HOST_ID_A2, token: TOKEN_A2, endpoint: ENDPOINT }
      })
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response('not found', { status: 404 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ job: null }), { status: 200 }))
    )

    const host = createDesktopExecutionHost({
      client: client.client,
      apiOrigin: API_ORIGIN,
      serviceKey: SERVICE_KEY,
      userDataPath: tempDir,
      getReadyRepositories: async () => []
    })
    await host.ensureHostForProject(PROJECT_ID)
    await vi.advanceTimersByTimeAsync(0)
    await flushUntil(async () => (await host.getHostStatus(PROJECT_ID)).status === 'error')
    expect(await host.ensureHostForProject(PROJECT_ID)).toEqual({ hostId: HOST_ID_A2 })
    expect(client.bridge.pairExecutionHost).toHaveBeenCalledTimes(2)
    host.dispose()
  })
})
