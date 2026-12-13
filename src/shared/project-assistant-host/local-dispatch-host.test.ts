import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildExternalDispatchKey,
  createLocalDispatchHostController,
  createLocalDispatchLedgerStore,
  createLocalDispatchProtocolClient,
  type LocalDispatchNativeExecutor,
  type LocalDispatchNativeWorkerSnapshot,
  type ReadyLocalDispatchRepository,
  type StartNativeLocalDispatchInput
} from './index'

const PROJECT_ID = '11111111-1111-4111-8111-111111111111'
const HOST_ID = '22222222-2222-4222-8222-222222222222'
const REPO_ID = '33333333-3333-4333-8333-333333333333'
const DISPATCH_ID = '44444444-5555-4666-8777-888888888888'
const ATTEMPT_ID = '99999999-9999-4999-8999-999999999999'
const WORKER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ENDPOINT = 'https://assistant.example.test/v1/execution-host'

const READY_REPOS: ReadyLocalDispatchRepository[] = [
  {
    cloudRepositoryId: REPO_ID,
    localRepoId: 'local-repo-1',
    localPath: '/tmp/repo-1',
    hooksTrusted: false
  }
]

function parseBody(init?: RequestInit): Record<string, unknown> {
  const parsed: unknown = JSON.parse(String(init?.body ?? '{}'))
  return typeof parsed === 'object' && parsed !== null
    ? Object.fromEntries(Object.entries(parsed))
    : {}
}

describe('local dispatch host controller crash recovery, fencing and revocation', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), 'orca-local-dispatch-host-'))
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    await rm(tempDir, { recursive: true, force: true })
  })

  it('recovers after crash when native worker already exists without creating a duplicate worker or worktree', async () => {
    const ledgerPath = path.join(tempDir, 'ledger.json')
    const externalKey = buildExternalDispatchKey(DISPATCH_ID, ATTEMPT_ID)
    const initialStore = createLocalDispatchLedgerStore(ledgerPath)
    await initialStore.upsert({
      dispatchId: DISPATCH_ID,
      attemptId: ATTEMPT_ID,
      attemptNumber: 1,
      claimEpoch: 1,
      projectId: PROJECT_ID,
      hostId: HOST_ID,
      action: 'modify',
      executionPolicy: 'workspace-write',
      agent: 'codex',
      repositoryId: REPO_ID,
      taskTitle: 'Patch auth client',
      taskPrompt: 'Fix token rotation lock.',
      gitDelivery: 'local-worktree-only',
      resultVisibility: 'shared-room',
      externalDispatchKey: externalKey,
      worktreeName: 'pa-44444444',
      branchName: 'orca-pa/44444444',
      localState: 'worker-starting',
      nativeDispatchId: null,
      taskId: null,
      runId: null,
      worktreeId: null,
      sessionId: null,
      stageLabel: 'Starting',
      summaryText: null,
      diffStats: null,
      errorMessage: null,
      revocationCode: null,
      cloudSettled: false,
      stopAcked: false,
      updatedAt: '2026-04-19T10:00:00.000Z'
    })

    let workerPhase: LocalDispatchNativeWorkerSnapshot['phase'] = 'running'
    const startDispatch = vi.fn()
    const executor: LocalDispatchNativeExecutor = {
      isAvailable: () => true,
      lookupByExternalKey: vi.fn(async (key) =>
        key === externalKey
          ? {
              nativeDispatchId: 'native-disp-1',
              taskId: 'task-1',
              runId: 'run-1',
              worktreeId: 'local-repo-1::pa-44444444',
              sessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
              phase: workerPhase,
              stageLabel: 'Editing files',
              summaryText: workerPhase === 'completed' ? 'Patched auth refresh lock.' : null,
              diffStats:
                workerPhase === 'completed'
                  ? { filesChanged: 1, insertions: 12, deletions: 3 }
                  : null,
              errorMessage: null
            }
          : null
      ),
      observeDispatch: vi.fn(async () => ({
        nativeDispatchId: 'native-disp-1',
        taskId: 'task-1',
        runId: 'run-1',
        worktreeId: 'local-repo-1::pa-44444444',
        sessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        phase: workerPhase,
        stageLabel: workerPhase === 'completed' ? 'Done' : 'Editing files',
        summaryText: workerPhase === 'completed' ? 'Patched auth refresh lock.' : null,
        diffStats:
          workerPhase === 'completed' ? { filesChanged: 1, insertions: 12, deletions: 3 } : null,
        errorMessage: null
      })),
      startDispatch,
      stopDispatch: vi.fn(async () => true),
      subscribeChanges: () => () => {}
    }

    const actions: Record<string, unknown>[] = []
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = parseBody(init)
      actions.push(body)
      if (body.kind === 'reconcile-dispatch') {
        return new Response(
          JSON.stringify({
            ack: true,
            claimEpoch: 2,
            leaseSeconds: 30,
            contextToken: 'ctx-2',
            settled: false
          }),
          { status: 200 }
        )
      }
      if (body.kind === 'poll-dispatches') {
        return new Response(JSON.stringify({ dispatch: null }), { status: 200 })
      }
      return new Response(JSON.stringify({ ack: true }), { status: 200 })
    })

    const ledgerAfterRestart = createLocalDispatchLedgerStore(ledgerPath)
    const controller = createLocalDispatchHostController({
      projectId: PROJECT_ID,
      hostId: HOST_ID,
      ledger: ledgerAfterRestart,
      protocol: createLocalDispatchProtocolClient(
        () => ({ endpoint: ENDPOINT, token: 'tok', workerId: WORKER_ID }),
        (url, init) => fetchMock(url, init)
      ),
      executor
    })

    const signal = new AbortController().signal
    const first = await controller.runCycle({
      agents: ['codex'],
      readyRepositories: READY_REPOS,
      signal
    })
    expect(first).toEqual({ kind: 'ok', activeCount: 1 })
    expect(actions.some((a) => a.kind === 'reconcile-dispatch' && a.localState === 'running')).toBe(
      true
    )

    const target = await ledgerAfterRestart.resolveTarget(DISPATCH_ID)
    expect(target).toEqual({
      dispatchId: DISPATCH_ID,
      worktreeId: 'local-repo-1::pa-44444444',
      sessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      branchName: 'orca-pa/44444444',
      worktreeName: 'pa-44444444',
      action: 'modify'
    })

    workerPhase = 'completed'
    const second = await controller.runCycle({
      agents: ['codex'],
      readyRepositories: READY_REPOS,
      signal
    })
    expect(second).toEqual({ kind: 'ok', activeCount: 0 })
    expect(actions).toContainEqual(
      expect.objectContaining({
        kind: 'complete-dispatch',
        dispatchId: DISPATCH_ID,
        attemptId: ATTEMPT_ID,
        claimEpoch: 2,
        summary: 'Patched auth refresh lock.',
        diffStats: { filesChanged: 1, insertions: 12, deletions: 3 }
      })
    )
    controller.dispose()
  })

  it('fails with outcome unknown instead of renewing a running lease when the native record is missing', async () => {
    const ledger = createLocalDispatchLedgerStore(path.join(tempDir, 'ledger-missing-native.json'))
    await ledger.upsert({
      dispatchId: DISPATCH_ID,
      attemptId: ATTEMPT_ID,
      attemptNumber: 1,
      claimEpoch: 1,
      projectId: PROJECT_ID,
      hostId: HOST_ID,
      action: 'modify',
      executionPolicy: 'workspace-write',
      agent: 'codex',
      repositoryId: REPO_ID,
      taskTitle: 'Patch auth client',
      taskPrompt: 'Fix token rotation lock.',
      gitDelivery: 'local-worktree-only',
      resultVisibility: 'shared-room',
      externalDispatchKey: buildExternalDispatchKey(DISPATCH_ID, ATTEMPT_ID),
      worktreeName: 'pa-44444444',
      branchName: 'orca-pa/44444444',
      localState: 'running',
      nativeDispatchId: 'missing-native-worker',
      taskId: 'task-1',
      runId: 'run-1',
      worktreeId: 'local-repo-1::pa-44444444',
      sessionId: null,
      stageLabel: 'Running',
      summaryText: null,
      diffStats: null,
      errorMessage: null,
      revocationCode: null,
      cloudSettled: false,
      stopAcked: false,
      updatedAt: '2026-04-19T10:00:00.000Z'
    })
    const actions: Record<string, unknown>[] = []
    const controller = createLocalDispatchHostController({
      projectId: PROJECT_ID,
      hostId: HOST_ID,
      ledger,
      protocol: createLocalDispatchProtocolClient(
        () => ({ endpoint: ENDPOINT, token: 'tok', workerId: WORKER_ID }),
        async (_url, init) => {
          const body = parseBody(init)
          actions.push(body)
          return body.kind === 'reconcile-dispatch'
            ? new Response(JSON.stringify({ ack: true, claimEpoch: 2, settled: true }), {
                status: 200
              })
            : new Response(JSON.stringify({ dispatch: null }), { status: 200 })
        }
      ),
      executor: {
        isAvailable: () => true,
        lookupByExternalKey: async () => null,
        observeDispatch: async () => null,
        startDispatch: async () => {
          throw new Error('must not restart a worker with a missing native identity')
        },
        stopDispatch: async () => true,
        subscribeChanges: () => () => {}
      }
    })

    await expect(
      controller.runCycle({
        agents: ['codex'],
        readyRepositories: READY_REPOS,
        signal: new AbortController().signal
      })
    ).resolves.toEqual({ kind: 'ok', activeCount: 0 })
    expect(actions[0]).toMatchObject({ kind: 'reconcile-dispatch', localState: 'failed' })
    expect(actions.some((action) => action.localState === 'running')).toBe(false)
    expect((await ledger.get(DISPATCH_ID))?.errorMessage).toMatch(/outcome is unknown/i)
    controller.dispose()
  })

  it('recovers from attempt-conflict fencing responses and stops + acks revoked dispatches immediately', async () => {
    const ledgerPath = path.join(tempDir, 'ledger-revoke.json')
    const ledger = createLocalDispatchLedgerStore(ledgerPath)
    const startDispatch = vi.fn(async (): Promise<LocalDispatchNativeWorkerSnapshot> => ({
      nativeDispatchId: 'native-disp-2',
      taskId: 'task-2',
      runId: 'run-2',
      worktreeId: 'local-repo-1::pa-44444444',
      sessionId: null,
      phase: 'running' as const,
      stageLabel: 'Inspecting',
      summaryText: null,
      diffStats: null,
      errorMessage: null
    }))
    const stopDispatch = vi.fn(async () => true)
    const executor: LocalDispatchNativeExecutor = {
      isAvailable: () => true,
      lookupByExternalKey: vi.fn(async () => null),
      observeDispatch: vi.fn(async () => ({
        nativeDispatchId: 'native-disp-2',
        taskId: 'task-2',
        runId: 'run-2',
        worktreeId: 'local-repo-1::pa-44444444',
        sessionId: null,
        phase: 'running' as const,
        stageLabel: 'Inspecting',
        summaryText: null,
        diffStats: null,
        errorMessage: null
      })),
      startDispatch,
      stopDispatch,
      subscribeChanges: () => () => {}
    }

    let claimedOnce = false
    let conflictSent = false
    let revokeOnNextPoll = false
    const actions: Record<string, unknown>[] = []
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = parseBody(init)
      actions.push(body)
      if (body.kind === 'poll-dispatches') {
        if (revokeOnNextPoll) {
          return new Response(
            JSON.stringify({
              dispatch: null,
              abortDispatchIds: [DISPATCH_ID],
              revokedDispatches: [{ dispatchId: DISPATCH_ID, code: 'host-revoked' }]
            }),
            { status: 200 }
          )
        }
        if (!claimedOnce) {
          claimedOnce = true
          return new Response(
            JSON.stringify({
              dispatch: {
                dispatchId: DISPATCH_ID,
                attemptId: ATTEMPT_ID,
                attemptNumber: 1,
                claimEpoch: 1,
                leaseSeconds: 30,
                action: 'inspect',
                executionPolicy: 'read-only',
                agent: 'claude',
                repositoryId: REPO_ID,
                repositoryIds: [REPO_ID],
                taskTitle: 'Inspect auth',
                taskPrompt: 'Read auth client.',
                gitDelivery: 'local-worktree-only',
                resultVisibility: 'requester-only',
                contextToken: 'ctx-1'
              }
            }),
            { status: 200 }
          )
        }
        return new Response(JSON.stringify({ dispatch: null }), { status: 200 })
      }
      if (body.kind === 'heartbeat-dispatch' && !conflictSent) {
        conflictSent = true
        return new Response(
          JSON.stringify({
            error: { code: 'attempt-conflict', message: 'Stale claimEpoch', retryable: false }
          }),
          { status: 409 }
        )
      }
      if (body.kind === 'reconcile-dispatch') {
        return new Response(
          JSON.stringify({
            ack: true,
            claimEpoch: 3,
            leaseSeconds: 30,
            contextToken: 'ctx-3',
            settled: false
          }),
          { status: 200 }
        )
      }
      return new Response(JSON.stringify({ ack: true }), { status: 200 })
    })

    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    const controller = createLocalDispatchHostController({
      projectId: PROJECT_ID,
      hostId: HOST_ID,
      ledger,
      protocol: createLocalDispatchProtocolClient(
        () => ({ endpoint: ENDPOINT, token: 'tok', workerId: WORKER_ID }),
        (url, init) => fetchMock(url, init)
      ),
      executor
    })

    const signal = new AbortController().signal
    await controller.runCycle({ agents: ['claude'], readyRepositories: READY_REPOS, signal })
    expect(startDispatch).toHaveBeenCalledTimes(1)
    expect(startDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'inspect',
        executionPolicy: 'read-only',
        hooksTrusted: false,
        worktreeName: 'pa-44444444',
        branchName: null
      })
    )

    vi.setSystemTime(Date.now() + 15_000)
    await controller.runCycle({ agents: ['claude'], readyRepositories: READY_REPOS, signal })
    expect(actions.some((a) => a.kind === 'heartbeat-dispatch')).toBe(true)
    expect(actions.some((a) => a.kind === 'reconcile-dispatch')).toBe(true)
    expect((await ledger.get(DISPATCH_ID))?.claimEpoch).toBe(3)

    revokeOnNextPoll = true
    await controller.runCycle({ agents: ['claude'], readyRepositories: READY_REPOS, signal })
    expect(stopDispatch).toHaveBeenCalledWith(
      'native-disp-2',
      expect.stringContaining('host-revoked')
    )
    expect(actions).toContainEqual(
      expect.objectContaining({
        kind: 'ack-dispatch-stop',
        dispatchId: DISPATCH_ID
      })
    )
    const settled = await ledger.get(DISPATCH_ID)
    expect(settled?.localState).toBe('revoked')
    expect(settled?.stopAcked).toBe(true)
    controller.dispose()
  })

  it('does not start a retried attempt until the previous attempt worker is confirmed stopped', async () => {
    const ledgerPath = path.join(tempDir, 'ledger-retry.json')
    const ledger = createLocalDispatchLedgerStore(ledgerPath)
    const attempt2Id = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
    const attempt2Key = buildExternalDispatchKey(DISPATCH_ID, attempt2Id)
    const order: string[] = []
    let stopConfirmed = false
    const startDispatch = vi.fn(
      async (input: StartNativeLocalDispatchInput): Promise<LocalDispatchNativeWorkerSnapshot> => {
        order.push('start')
        return {
          nativeDispatchId: input.attemptId === attempt2Id ? 'native-disp-2' : 'native-disp-1',
          taskId: 'task-1',
          runId: 'run-1',
          worktreeId: 'local-repo-1::pa-44444444',
          sessionId: null,
          phase: 'running' as const,
          stageLabel: 'Running',
          summaryText: null,
          diffStats: null,
          errorMessage: null
        }
      }
    )
    const stopByDispatchId = vi.fn(async (): Promise<boolean> => {
      order.push('stop')
      return stopConfirmed
    })
    const executor: LocalDispatchNativeExecutor = {
      isAvailable: () => true,
      lookupByExternalKey: vi.fn(async () => null),
      observeDispatch: vi.fn(async () => ({
        nativeDispatchId: 'native-disp-1',
        taskId: 'task-1',
        runId: 'run-1',
        worktreeId: 'local-repo-1::pa-44444444',
        sessionId: null,
        phase: 'running' as const,
        stageLabel: 'Running',
        summaryText: null,
        diffStats: null,
        errorMessage: null
      })),
      startDispatch,
      stopDispatch: vi.fn(async () => true),
      stopByDispatchId,
      subscribeChanges: () => () => {}
    }

    let pollCount = 0
    const claimResponse = (attemptId: string, attemptNumber: number, claimEpoch: number) =>
      new Response(
        JSON.stringify({
          dispatch: {
            dispatchId: DISPATCH_ID,
            attemptId,
            attemptNumber,
            claimEpoch,
            leaseSeconds: 30,
            action: 'modify',
            executionPolicy: 'workspace-write',
            agent: 'codex',
            repositoryId: REPO_ID,
            repositoryIds: [REPO_ID],
            taskTitle: 'Patch auth client',
            taskPrompt: 'Fix token rotation lock.',
            gitDelivery: 'local-worktree-only',
            resultVisibility: 'shared-room',
            contextToken: `ctx-${attemptNumber}`
          }
        }),
        { status: 200 }
      )
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = parseBody(init)
      if (body.kind === 'poll-dispatches') {
        pollCount += 1
        return pollCount === 1 ? claimResponse(ATTEMPT_ID, 1, 1) : claimResponse(attempt2Id, 2, 1)
      }
      return new Response(JSON.stringify({ ack: true }), { status: 200 })
    })

    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    const controller = createLocalDispatchHostController({
      projectId: PROJECT_ID,
      hostId: HOST_ID,
      ledger,
      protocol: createLocalDispatchProtocolClient(
        () => ({ endpoint: ENDPOINT, token: 'tok', workerId: WORKER_ID }),
        (url, init) => fetchMock(url, init)
      ),
      executor
    })

    const signal = new AbortController().signal
    await controller.runCycle({ agents: ['codex'], readyRepositories: READY_REPOS, signal })
    expect(startDispatch).toHaveBeenCalledTimes(1)
    expect(startDispatch).toHaveBeenCalledWith(expect.objectContaining({ attemptId: ATTEMPT_ID }))

    vi.setSystemTime(Date.now() + 15_000)
    await controller.runCycle({ agents: ['codex'], readyRepositories: READY_REPOS, signal })
    expect(order).toEqual(['start', 'stop'])
    const kept = await ledger.get(DISPATCH_ID)
    expect(kept?.attemptId).toBe(ATTEMPT_ID)
    expect(kept?.localState).toBe('running')

    stopConfirmed = true
    vi.setSystemTime(Date.now() + 15_000)
    const result = await controller.runCycle({
      agents: ['codex'],
      readyRepositories: READY_REPOS,
      signal
    })
    expect(result).toEqual({ kind: 'ok', activeCount: 1 })
    expect(order).toEqual(['start', 'stop', 'stop', 'start'])
    expect(startDispatch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        attemptId: attempt2Id,
        externalDispatchKey: attempt2Key,
        worktreeName: 'pa-44444444-a2',
        branchName: 'orca-pa/44444444-a2'
      })
    )
    const replaced = await ledger.get(DISPATCH_ID)
    expect(replaced?.attemptId).toBe(attempt2Id)
    expect(replaced?.attemptNumber).toBe(2)
    expect(replaced?.nativeDispatchId).toBe('native-disp-2')
    controller.dispose()
  })

  it('reports the live dispatch count when the dispatch poll fails transiently', async () => {
    const ledgerPath = path.join(tempDir, 'ledger-poll-failure.json')
    const ledger = createLocalDispatchLedgerStore(ledgerPath)
    const startDispatch = vi.fn(async (): Promise<LocalDispatchNativeWorkerSnapshot> => ({
      nativeDispatchId: 'native-disp-3',
      taskId: 'task-3',
      runId: 'run-3',
      worktreeId: 'local-repo-1::pa-44444444',
      sessionId: null,
      phase: 'running' as const,
      stageLabel: 'Running',
      summaryText: null,
      diffStats: null,
      errorMessage: null
    }))
    const executor: LocalDispatchNativeExecutor = {
      isAvailable: () => true,
      lookupByExternalKey: vi.fn(async () => null),
      observeDispatch: vi.fn(async () => ({
        nativeDispatchId: 'native-disp-3',
        taskId: 'task-3',
        runId: 'run-3',
        worktreeId: 'local-repo-1::pa-44444444',
        sessionId: null,
        phase: 'running' as const,
        stageLabel: 'Running',
        summaryText: null,
        diffStats: null,
        errorMessage: null
      })),
      startDispatch,
      stopDispatch: vi.fn(async () => true),
      subscribeChanges: () => () => {}
    }

    let pollFails = false
    let claimed = false
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = parseBody(init)
      if (body.kind === 'poll-dispatches') {
        if (pollFails) {
          return new Response(JSON.stringify({ error: { message: 'backend unavailable' } }), {
            status: 500
          })
        }
        if (!claimed) {
          claimed = true
          return new Response(
            JSON.stringify({
              dispatch: {
                dispatchId: DISPATCH_ID,
                attemptId: ATTEMPT_ID,
                attemptNumber: 1,
                claimEpoch: 1,
                leaseSeconds: 30,
                action: 'inspect',
                executionPolicy: 'read-only',
                agent: 'claude',
                repositoryId: REPO_ID,
                repositoryIds: [REPO_ID],
                taskTitle: 'Inspect auth',
                taskPrompt: 'Read auth client.',
                gitDelivery: 'local-worktree-only',
                resultVisibility: 'requester-only',
                contextToken: 'ctx-1'
              }
            }),
            { status: 200 }
          )
        }
        return new Response(JSON.stringify({ dispatch: null }), { status: 200 })
      }
      return new Response(JSON.stringify({ ack: true }), { status: 200 })
    })

    const controller = createLocalDispatchHostController({
      projectId: PROJECT_ID,
      hostId: HOST_ID,
      ledger,
      protocol: createLocalDispatchProtocolClient(
        () => ({ endpoint: ENDPOINT, token: 'tok', workerId: WORKER_ID }),
        (url, init) => fetchMock(url, init)
      ),
      executor
    })

    const signal = new AbortController().signal
    pollFails = true
    const idleFailure = await controller.runCycle({
      agents: ['claude'],
      readyRepositories: READY_REPOS,
      signal
    })
    expect(idleFailure).toEqual({
      kind: 'retry-error',
      message: expect.stringContaining('500'),
      activeCount: 0
    })

    pollFails = false
    await controller.runCycle({ agents: ['claude'], readyRepositories: READY_REPOS, signal })
    expect(startDispatch).toHaveBeenCalledTimes(1)

    pollFails = true
    const liveFailure = await controller.runCycle({
      agents: ['claude'],
      readyRepositories: READY_REPOS,
      signal
    })
    expect(liveFailure).toEqual({
      kind: 'retry-error',
      message: expect.any(String),
      activeCount: 1
    })
    controller.dispose()
  })
})
