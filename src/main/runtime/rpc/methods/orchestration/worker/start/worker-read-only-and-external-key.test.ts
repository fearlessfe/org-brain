import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatOrcaSessionAddress } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { agentSessionConversationView } from '../../../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { StructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { wrapReadOnlyStructuredWorkerDeps } from '../../../../../agent-session/installation/runtime-structured-agent-session-bootstrap'
import { structuredAgentRuntimeMetadata } from '../../../../../agent-session/installation/structured-agent-runtime-metadata'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { clearReadOnlyStructuredWorkerRegistryForTests } from '../../../../../orchestration/workers/launch/read-only-structured-worker-session'
import {
  grantWorkerContext,
  revokeWorkerContext,
  workerContextForSession
} from '../../../../../orchestration/workers/launch/worker-context-mcp'
import { structuredWorkerIdentities } from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { structuredWorkerProcessIncarnation } from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-incarnation'
import '../../../../../orchestration/db/contract-constants'
import '../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../orchestration/db/attempt-outcome-projection'
import {
  createWorkerReleaseFixture,
  workerIncarnation,
  workerPaneKey
} from '../release/worker-release.test-fixture'
import { startWorker } from '../worker-start-method'
import { addWorktree } from '../../../../../../git/worktrees/creation/worktree-add'
import { runTaskFolderGit } from '../../../../../workspaces/task-folder/task-folder-git'
import { cleanupEphemeralDetachedWorkerWorktree } from '../release/ephemeral-detached-worktree-cleanup'
import {
  isWorkerExecutionPolicyFeatureEnabled,
  withInheritedExecutionPolicy
} from './worker-execution-policy'

const WORKSPACE = 'repo::worktree'

function expectDispatchReceipt(value: unknown): { dispatchId: string; lastError?: string } {
  if (
    !value ||
    typeof value !== 'object' ||
    !('dispatchId' in value) ||
    typeof value.dispatchId !== 'string'
  ) {
    throw new Error(`Expected worker start receipt with dispatchId, got ${JSON.stringify(value)}`)
  }
  const lastError =
    'lastError' in value && typeof value.lastError === 'string' ? value.lastError : undefined
  return { dispatchId: value.dispatchId, ...(lastError !== undefined ? { lastError } : {}) }
}

function expectOrchestrationError(value: unknown): OrchestrationError {
  expect(value).toBeInstanceOf(OrchestrationError)
  if (!(value instanceof OrchestrationError)) {
    throw new Error('Expected OrchestrationError')
  }
  return value
}

function setupStructuredReadOnlyFixture(options: {
  agent: 'claude' | 'codex'
  defaultTabMode?: 'terminal' | 'chat'
  coordinatorPermission?: 'ask' | 'auto' | 'full-access'
  structuredSupport?: { supported: boolean; reason?: 'agent' | 'remote' | 'wsl' }
}) {
  const fixture = createWorkerReleaseFixture()
  const { db, runtime } = fixture
  vi.spyOn(runtime, 'getOrchestrationDispatchAuthority').mockImplementation((handle) => {
    const structured = structuredWorkerIdentities.get(handle)
    if (structured) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub exposes structured worker authority shape required by bindTerminal.
      return {
        terminalHandle: structured.handle,
        paneKey: structured.paneKey,
        processIncarnation: structured.processIncarnation,
        hostScope: structured.hostScope
      } as never
    }
    if (handle === 'term_worker') {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matches worker-release fixture authority for term_worker.
      return {
        terminalHandle: handle,
        paneKey: workerPaneKey,
        processIncarnation: workerIncarnation,
        hostScope: { kind: 'local', hostId: 'local' }
      } as never
    }
    return null
  })
  const sessionRecords = new Map<string, ReturnType<typeof agentSessionRecordFixture>>()
  const create = vi
    .fn<StructuredAgentSessionHost['create']>()
    .mockImplementation(async (_caller, intent) => {
      const base = agentSessionRecordFixture(
        agentSessionLeaseFixture({ sessionId: intent.envelope.sessionId })
      )
      const record = {
        ...base,
        provider: intent.provider,
        location: intent.location,
        options: intent.options
      }
      sessionRecords.set(intent.envelope.sessionId, record)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub satisfies only attach result fields consumed by structured session create.
      return {
        ok: true,
        replayed: false,
        fence: 1,
        cursor: { seq: 0, generation: 0 },
        value: { sessionId: intent.envelope.sessionId, fence: 1, record }
      } as never
    })

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub covers only settings fields read by worker start.
  vi.spyOn(runtime, 'requireStore').mockReturnValue({
    getSettings: () => ({
      nativeChatProviders: { [options.agent]: true },
      nativeChatPermissionMode: options.coordinatorPermission ?? 'full-access',
      ...(options.defaultTabMode === 'terminal'
        ? { agentLaunchChoices: { newAgentTabMode: 'terminal' } }
        : {})
    })
  } as never)
  vi.spyOn(runtime, 'getStructuredAgentSessionCreateSupport').mockResolvedValue(
    options.structuredSupport ?? { supported: true }
  )
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue()
  vi.spyOn(runtime, 'resolveStructuredAgentSessionCreateIntent').mockImplementation(
    async ({ envelope, agent: provider, worktree }) => {
      const base = agentSessionRecordFixture(
        agentSessionLeaseFixture({ sessionId: envelope.sessionId })
      )
      const workspaceId = worktree.startsWith('id:') ? worktree.slice(3) : worktree
      return {
        envelope: { ...envelope, expectedRuntimeFence: null, payloadFingerprint: '' },
        provider,
        agent: provider,
        runtimeKind: 'native',
        location: { ...base.location, workspaceId },
        accountHome: base.accountHome,
        options: {}
      }
    }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub covers only managed worktree fields read by worker start.
  vi.spyOn(runtime, 'showManagedWorktree').mockResolvedValue({
    id: WORKSPACE,
    repoId: 'repo-1',
    path: '/tmp/worktree',
    displayName: 'main'
  } as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub covers only repo fields read by worker start.
  vi.spyOn(runtime, 'showRepo').mockResolvedValue({
    id: 'repo-1',
    path: '/tmp/repo',
    displayName: 'repo'
  } as never)
  vi.spyOn(runtime, 'listManagedWorktrees').mockResolvedValue({
    worktrees: [],
    totalCount: 0,
    truncated: false
  })
  vi.spyOn(runtime, 'listRetiredWorktreeNames').mockResolvedValue({
    retiredNamesByRepo: {},
    retiredNameTiersByRepo: {}
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub supplies empty terminal list for worker start.
  vi.spyOn(runtime, 'listTerminals').mockResolvedValue({ terminals: [] } as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tab publication return value is unused by worker start.
  vi.spyOn(runtime, 'publishStructuredAgentSessionTab').mockResolvedValue(undefined as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub covers only child worktree and setup receipt fields read by worker start.
  const createManagedWorktree = vi.spyOn(runtime, 'createManagedWorktree').mockResolvedValue({
    worktree: {
      id: 'repo-1::child-wt',
      repoId: 'repo-1',
      path: '/tmp/child-wt',
      displayName: 'child-wt'
    },
    setupReceipt: {
      hookFound: true,
      startupPolicy: 'start-immediately',
      state: 'skipped'
    }
  } as never)

  const host = {
    create,
    hasSession: (id: string) => sessionRecords.has(id),
    getSessionTabId: () => undefined,
    captureAgentStartDestination: () => null,
    publishBackgroundTasks: () => {},
    send: vi.fn().mockImplementation(async (_caller, params) => {
      params.beforeRun?.()
      params.admitting?.()
      params.admitted?.()
      return {
        ok: true,
        value: {
          clientMessageId: 'msg-1',
          submission: { dispatchState: 'accepted' }
        }
      }
    }),
    waitForSendSettlement: vi.fn().mockResolvedValue({
      ok: true,
      value: {
        clientMessageId: 'msg-1',
        submission: { dispatchState: 'accepted' }
      }
    }),
    close: vi.fn().mockResolvedValue({ ok: true, value: { stopped: true } }),
    reads: {
      childLaunchPermissionMode: () => undefined,
      agentStarting: () => false,
      startWindingDown: () => false
    },
    deps: {
      logger: {
        debug: () => {},
        info: () => {},
        warn: () => {},
        error: () => {}
      },
      adapter: {
        runningPermissionMode: () => undefined,
        permissionModeRequiresAcquisition: () => false
      },
      store: {
        getRecord: (id: string) => sessionRecords.get(id) ?? null,
        selectWritableRecord: (id: string) => {
          const record = sessionRecords.get(id)
          return record ? { kind: 'writable', record } : { kind: 'missing' }
        },
        requireWritableRecord: (id: string) => {
          const record = sessionRecords.get(id)
          if (!record) {
            throw new Error(`Missing session ${id}`)
          }
          return record
        },
        getConversation: (id: string) => {
          const record = sessionRecords.get(id)
          return record ? agentSessionConversationView(record) : null
        },
        listConversations: () =>
          Array.from(sessionRecords.values(), (record) => agentSessionConversationView(record)),
        getOperationRow: () => null
      },
      agents: {
        definition: (provider: string) =>
          structuredAgentRuntimeMetadata(provider)?.definition ?? null
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub drives structured worker creation without spawning provider binaries.
  setStructuredAgentSessionHost(host as never)

  return {
    ...fixture,
    create,
    createManagedWorktree,
    sessionRecords,
    cleanup: () => {
      setStructuredAgentSessionHost(null)
      clearReadOnlyStructuredWorkerRegistryForTests()
      db.close()
      vi.restoreAllMocks()
    }
  }
}

describe('workerStart read-only executionPolicy and externalDispatchKey invariants', () => {
  afterEach(() => {
    setStructuredAgentSessionHost(null)
    clearReadOnlyStructuredWorkerRegistryForTests()
    vi.restoreAllMocks()
  })

  it('deduplicates repeated workerStart calls by externalDispatchKey with zero leaked Tasks or worktrees', async () => {
    const harness = setupStructuredReadOnlyFixture({ agent: 'claude' })
    try {
      const first = expectDispatchReceipt(
        await startWorker(
          {
            from: 'term_coord',
            spec: 'Run once',
            agent: 'claude',
            externalDispatchKey: 'ext-key-worker-1'
          },
          { runtime: harness.runtime }
        )
      )

      expect(harness.db.getWorkerDispatchByExternalKey('ext-key-worker-1')?.dispatch_id).toBe(
        first.dispatchId
      )

      const duplicateError = await startWorker(
        {
          from: 'term_coord',
          spec: 'Run duplicate',
          agent: 'claude',
          worktree: 'new-child',
          externalDispatchKey: 'ext-key-worker-1'
        },
        { runtime: harness.runtime }
      ).catch((error: unknown) => error)

      const err = expectOrchestrationError(duplicateError)
      expect(err.code).toBe('request_mismatch')
      expect(err.data).toMatchObject({
        effectsApplied: false,
        externalDispatchKey: 'ext-key-worker-1',
        dispatchId: first.dispatchId
      })

      expect(harness.createManagedWorktree).not.toHaveBeenCalled()
      const taskCount = harness.db.db.prepare('SELECT COUNT(*) AS count FROM tasks').get()
      expect(taskCount?.count).toBe(1)
    } finally {
      harness.cleanup()
    }
  })

  it.each(['pi', 'opencode', 'cursor', 'gemini', 'antigravity'] as const)(
    'fails closed for unsupported read-only agent %s before creating a dispatch or worktree',
    async (agent) => {
      const harness = setupStructuredReadOnlyFixture({ agent: 'claude' })
      try {
        const rejected = await startWorker(
          {
            from: 'term_coord',
            spec: 'Audit repo',
            agent,
            worktree: 'new-child',
            executionPolicy: 'read-only'
          },
          { runtime: harness.runtime }
        ).catch((error: unknown) => error)

        const err = expectOrchestrationError(rejected)
        expect(err.code).toBe('capability_unsupported')
        expect(err.data).toMatchObject({ effectsApplied: false })

        expect(harness.createManagedWorktree).not.toHaveBeenCalled()
        expect(harness.create).not.toHaveBeenCalled()
        const dispatchCount = harness.db.db
          .prepare('SELECT COUNT(*) AS count FROM worker_dispatches')
          .get()
        expect(dispatchCount?.count).toBe(0)
      } finally {
        harness.cleanup()
      }
    }
  )

  it('fails closed when read-only is combined with --on remote host or --terminal reuse', async () => {
    const harness = setupStructuredReadOnlyFixture({ agent: 'claude' })
    try {
      await expect(
        startWorker(
          {
            from: 'term_coord',
            spec: 'Remote read-only',
            agent: 'claude',
            on: 'peer-server',
            executionPolicy: 'read-only'
          },
          { runtime: harness.runtime }
        )
      ).rejects.toMatchObject({
        code: 'capability_unsupported',
        data: { effectsApplied: false }
      })

      await expect(
        startWorker(
          {
            from: 'term_coord',
            spec: 'Reuse read-only',
            terminal: 'term_worker',
            executionPolicy: 'read-only'
          },
          { runtime: harness.runtime }
        )
      ).rejects.toMatchObject({
        code: 'capability_unsupported',
        data: { effectsApplied: false }
      })

      expect(harness.runtime.createTerminal).not.toHaveBeenCalled()
      expect(harness.create).not.toHaveBeenCalled()
      await expect(
        startWorker(
          { from: 'term_coord', spec: 'Remote', on: 'peer-server', externalDispatchKey: 'k' },
          { runtime: harness.runtime }
        )
      ).rejects.toMatchObject({ code: 'capability_unsupported' })
    } finally {
      harness.cleanup()
    }
  })

  it('refuses structured-to-terminal downgrade for claude/codex under read-only before creating any side effects', async () => {
    const harness = setupStructuredReadOnlyFixture({
      agent: 'claude',
      structuredSupport: { supported: false, reason: 'wsl' }
    })
    try {
      const downgraded = await startWorker(
        {
          from: 'term_coord',
          spec: 'Read-only on WSL',
          agent: 'claude',
          worktree: 'new-child',
          executionPolicy: 'read-only'
        },
        { runtime: harness.runtime }
      ).catch((error: unknown) => error)

      const err = expectOrchestrationError(downgraded)
      expect(err.code).toBe('capability_unsupported')
      expect(err.data).toMatchObject({ effectsApplied: false, executionPolicy: 'read-only' })

      expect(harness.createManagedWorktree).not.toHaveBeenCalled()
      expect(harness.runtime.createTerminal).not.toHaveBeenCalled()
      const dispatchCount = harness.db.db
        .prepare('SELECT COUNT(*) AS count FROM worker_dispatches')
        .get()
      expect(dispatchCount?.count).toBe(0)
    } finally {
      harness.cleanup()
    }
  })

  it.each(['claude', 'codex'] as const)(
    'enforces setup skip, structured mode, read-only-worker, ask permission, and zero secret env for read-only %s workers',
    async (agent) => {
      const harness = setupStructuredReadOnlyFixture({
        agent,
        defaultTabMode: 'terminal',
        coordinatorPermission: 'full-access'
      })
      try {
        const rawReceipt = await startWorker(
          {
            from: 'term_coord',
            spec: 'Inspect code safely',
            agent,
            worktree: 'new-child',
            setup: 'run',
            executionPolicy: 'read-only'
          },
          { runtime: harness.runtime }
        )
        const receipt = expectDispatchReceipt(rawReceipt)

        expect(rawReceipt).toEqual(
          expect.objectContaining({
            state: 'ready',
            mode: expect.objectContaining({ mode: 'structured' })
          })
        )
        expect(harness.createManagedWorktree).toHaveBeenCalledTimes(1)
        const createWorktreeArgs = harness.createManagedWorktree.mock.calls[0]?.[0]
        expect(createWorktreeArgs?.setupDecision).toBe('skip')
        expect(createWorktreeArgs).not.toHaveProperty('startupAgent')

        const workerRow = harness.db.getWorkerDispatch(receipt.dispatchId)
        expect(JSON.parse(workerRow!.start_options)).toMatchObject({
          executionPolicy: 'read-only',
          setup: 'skip'
        })
        expect(
          withInheritedExecutionPolicy(harness.db, { retryOf: receipt.dispatchId }, undefined)
        ).toEqual({ retryOf: receipt.dispatchId, executionPolicy: 'read-only' })
        expect(() =>
          withInheritedExecutionPolicy(harness.db, { terminal: 'term_worker' }, receipt.dispatchId)
        ).toThrow(/read-only/)

        expect(harness.create).toHaveBeenCalledTimes(1)
        const createIntent = harness.create.mock.calls[0]![1]
        const sessionId = createIntent.envelope.sessionId
        expect(createIntent.options?.permissionMode).toBe('ask')

        const record = harness.sessionRecords.get(sessionId)!
        const botLookSessionId = testOrcaSessionId('88888888-8888-4888-8888-888888888888')
        const baseDeps = {
          readOnlySession: (id: string) =>
            id === botLookSessionId ? ('look-around' as const) : null,
          resolveSessionEnv: async (_record: typeof record) => ({
            PROJECT_SECRET_TOKEN: 'leaked-secret'
          })
        }
        const wrappedDeps = wrapReadOnlyStructuredWorkerDeps(baseDeps, () => harness.db)
        expect(wrappedDeps.readOnlySession(sessionId)).toBe('read-only-worker')
        expect(wrappedDeps.readOnlySession(botLookSessionId)).toBe('look-around')
        expect(await wrappedDeps.resolveSessionEnv(record)).toEqual({})

        // Simulate restart: drop in-memory registry and rely on persisted process_incarnation + start_options.
        expect(harness.db.getDispatchContextById(receipt.dispatchId)?.process_incarnation).toBe(
          structuredWorkerProcessIncarnation(sessionId)
        )
        clearReadOnlyStructuredWorkerRegistryForTests()
        expect(wrappedDeps.readOnlySession(sessionId)).toBe('read-only-worker')
        expect(await wrappedDeps.resolveSessionEnv(record)).toEqual({})

        // Post-worktree downgrade guard: even if host create fails/downgrades after worktree creation,
        // read-only refuses terminal surface fallback instead of spawning an unguarded terminal.
        let postCreateCalls = 0
        vi.mocked(harness.runtime.getStructuredAgentSessionCreateSupport).mockImplementation(
          async () => {
            postCreateCalls += 1
            return postCreateCalls === 1 ? { supported: true } : { supported: false, reason: 'wsl' }
          }
        )
        const postCreateResult = await startWorker(
          {
            from: 'term_coord',
            spec: 'Fail closed after worktree create if host downgrades',
            agent,
            worktree: 'new-child',
            executionPolicy: 'read-only'
          },
          { runtime: harness.runtime }
        )
        expect(postCreateResult).toMatchObject({
          state: 'failed',
          failedStage: 'terminal_create'
        })
        expect(expectDispatchReceipt(postCreateResult).lastError).toContain(
          "executionPolicy 'read-only' refuses fallback to a terminal agent surface"
        )
        expect(harness.runtime.createTerminal).not.toHaveBeenCalled()

        // Normal unrelated session still retains bot/project session env.
        const normalSessionId = testOrcaSessionId('99999999-9999-4999-8999-999999999999')
        const normalRecord = {
          ...record,
          sessionId: normalSessionId,
          orcaAddress: formatOrcaSessionAddress(normalSessionId)
        }
        expect(wrappedDeps.readOnlySession(normalSessionId)).toBeNull()
        expect(await wrappedDeps.resolveSessionEnv(normalRecord)).toEqual({
          PROJECT_SECRET_TOKEN: 'leaked-secret'
        })
      } finally {
        harness.cleanup()
      }
    }
  )

  it('grants a dispatch context only to its own worker session, and none without a token', async () => {
    const harness = setupStructuredReadOnlyFixture({ agent: 'claude' })
    const context = (token: string) => ({ name: 'orca_task', url: 'https://ctx.test/mcp', token })
    const start = (spec: string, key: string) =>
      harness.call('orchestration.workerStart', {
        from: 'term_coord',
        spec,
        agent: 'claude',
        worktree: 'new-child',
        executionPolicy: 'read-only',
        externalDispatchKey: key
      })
    try {
      // The desktop executor grants before startWorker, in memory, keyed by the Dispatch key.
      grantWorkerContext('ext-key-context-a', context('a'.repeat(64)))
      grantWorkerContext('ext-key-context-b', context('b'.repeat(64)))
      await start('Inspect with context A', 'ext-key-context-a')
      const sessionA = harness.create.mock.calls[0]![1].envelope.sessionId
      expect(workerContextForSession(sessionA, harness.db)).toEqual(context('a'.repeat(64)))
      // A session with no external Dispatch resolves no context at all.
      expect(
        workerContextForSession(
          testOrcaSessionId('77777777-7777-4777-8777-777777777777'),
          harness.db
        )
      ).toBeNull()
      await start('Inspect with context B', 'ext-key-context-b')
      const sessionB = harness.create.mock.calls[1]![1].envelope.sessionId
      // Each dispatch's session reads only its own dispatch's token, never another's.
      expect(workerContextForSession(sessionB, harness.db)).toEqual(context('b'.repeat(64)))
      expect(workerContextForSession(sessionA, harness.db)).toEqual(context('a'.repeat(64)))
      // No grant for this Dispatch: its worker resolves no context (fail-closed).
      await start('Inspect with no grant', 'ext-key-context-c')
      const sessionC = harness.create.mock.calls[2]![1].envelope.sessionId
      expect(workerContextForSession(sessionC, harness.db)).toBeNull()
      revokeWorkerContext('ext-key-context-a')
      expect(workerContextForSession(sessionA, harness.db)).toBeNull()
    } finally {
      harness.cleanup()
    }
  })

  it.each(['false', '0'] as const)(
    'fails closed on executionPolicy and externalDispatchKey when ORCA_WORKER_EXECUTION_POLICY_ENABLED=%s',
    async (flagValue) => {
      const harness = setupStructuredReadOnlyFixture({ agent: 'claude' })
      try {
        expect(isWorkerExecutionPolicyFeatureEnabled({})).toBe(true)
        expect(
          isWorkerExecutionPolicyFeatureEnabled({ ORCA_WORKER_EXECUTION_POLICY_ENABLED: 'true' })
        ).toBe(true)
        expect(
          isWorkerExecutionPolicyFeatureEnabled({ ORCA_WORKER_EXECUTION_POLICY_ENABLED: flagValue })
        ).toBe(false)

        await expect(
          startWorker(
            {
              from: 'term_coord',
              spec: 'Unverifiable existing worktree must fail closed',
              agent: 'claude',
              executionPolicy: 'read-only'
            },
            { runtime: harness.runtime }
          )
        ).rejects.toMatchObject({ code: 'invalid_argument' })

        const prior = expectDispatchReceipt(
          await startWorker(
            {
              from: 'term_coord',
              spec: 'Initial read-only dispatch before kill switch',
              agent: 'claude',
              worktree: 'new-detached',
              executionPolicy: 'read-only'
            },
            { runtime: harness.runtime }
          )
        )

        vi.stubEnv('ORCA_WORKER_EXECUTION_POLICY_ENABLED', flagValue)
        harness.createManagedWorktree.mockClear()
        harness.create.mockClear()

        for (const blockedParams of [
          {
            from: 'term_coord',
            spec: 'Blocked read-only',
            agent: 'claude' as const,
            worktree: 'new-child',
            executionPolicy: 'read-only' as const
          },
          {
            from: 'term_coord',
            spec: 'Blocked workspace-write',
            agent: 'claude' as const,
            executionPolicy: 'workspace-write' as const
          },
          {
            from: 'term_coord',
            spec: 'Blocked externalDispatchKey',
            agent: 'claude' as const,
            externalDispatchKey: 'ext-disabled-1'
          }
        ]) {
          await expect(
            startWorker(blockedParams, { runtime: harness.runtime })
          ).rejects.toMatchObject({
            code: 'capability_unsupported',
            data: { effectsApplied: false }
          })
        }

        expect(() =>
          withInheritedExecutionPolicy(harness.db, { retryOf: prior.dispatchId }, undefined)
        ).toThrow(OrchestrationError)

        expect(harness.createManagedWorktree).not.toHaveBeenCalled()
        expect(harness.create).not.toHaveBeenCalled()
        const dispatchCount = harness.db.db
          .prepare('SELECT COUNT(*) AS count FROM worker_dispatches')
          .get()
        expect(dispatchCount?.count).toBe(1)
      } finally {
        vi.unstubAllEnvs()
        harness.cleanup()
      }
    }
  )

  it('creates clean HEAD --detach ephemeral worktrees without touching dirty main checkouts, blocks dirty existing read-only runs without opt-in, and cleans up on release', async () => {
    const tempRoot = await mkdtemp(path.join(tmpdir(), 'orca-readonly-detached-'))
    const repoPath = path.join(tempRoot, 'main-repo')
    const detachedPath = path.join(tempRoot, 'pa-detached')
    const harness = setupStructuredReadOnlyFixture({ agent: 'claude' })
    try {
      await runTaskFolderGit(tempRoot, ['init', repoPath])
      await runTaskFolderGit(repoPath, ['config', 'user.email', 'test@example.test'])
      await runTaskFolderGit(repoPath, ['config', 'user.name', 'Test User'])
      await writeFile(path.join(repoPath, 'tracked.txt'), 'committed-v1\n', 'utf8')
      await runTaskFolderGit(repoPath, ['add', 'tracked.txt'])
      await runTaskFolderGit(repoPath, ['commit', '-m', 'init'])

      // Construct staged, unstaged, and untracked changes in the user's main checkout (AC-5).
      await writeFile(path.join(repoPath, 'staged.txt'), 'staged-secret\n', 'utf8')
      await runTaskFolderGit(repoPath, ['add', 'staged.txt'])
      await writeFile(path.join(repoPath, 'tracked.txt'), 'unstaged-local-edit\n', 'utf8')
      await writeFile(path.join(repoPath, '.env.local'), 'LOCAL_SECRET=keep-me\n', 'utf8')
      const beforeStatus = await runTaskFolderGit(repoPath, ['status', '--porcelain=v1', '-uall'])

      await addWorktree(repoPath, detachedPath, '', 'HEAD', false, false, { detach: true })
      expect(await readFile(path.join(detachedPath, 'tracked.txt'), 'utf8')).toBe('committed-v1\n')
      await expect(readFile(path.join(detachedPath, '.env.local'), 'utf8')).rejects.toThrow()
      const detachedBranch = (
        await runTaskFolderGit(detachedPath, ['symbolic-ref', '-q', 'HEAD']).catch(() => '')
      ).trim()
      expect(detachedBranch).toBe('')

      // Dirty existing checkout is refused for read-only unless allowExistingWorktreeReadOnly is explicitly enabled.
      vi.spyOn(harness.runtime, 'showManagedWorktree').mockImplementation(async (selector) => {
        const id = selector.startsWith('id:') ? selector.slice(3) : selector
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub satisfies managed worktree fields inspected by worker start.
        return {
          id,
          repoId: 'repo',
          path: id === WORKSPACE ? repoPath : detachedPath,
          displayName: 'wt'
        } as never
      })
      await expect(
        startWorker(
          {
            from: 'term_coord',
            spec: 'Inspect dirty main checkout without opt-in',
            agent: 'claude',
            executionPolicy: 'read-only'
          },
          { runtime: harness.runtime }
        )
      ).rejects.toMatchObject({
        code: 'invalid_argument',
        data: { effectsApplied: false, executionPolicy: 'read-only' }
      })

      // Headless external dispatch with `new-detached` creates an ephemeral detached worktree and cleans it up.
      const removeSpy = vi
        .spyOn(harness.runtime, 'removeManagedWorktree')
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub covers only removal call verification in unit test.
        .mockResolvedValue({ removed: true } as never)
      const hostCoordinatorSessionId = testOrcaSessionId('88888888-8888-4888-8888-888888888888')
      const hostCoordinatorAddress = formatOrcaSessionAddress(hostCoordinatorSessionId)
      const receipt = expectDispatchReceipt(
        await startWorker(
          {
            from: hostCoordinatorAddress,
            repo: 'repo',
            worktree: 'new-detached',
            name: 'pa-inspect',
            spec: 'Inspect clean HEAD snapshot',
            agent: 'claude',
            executionPolicy: 'read-only',
            externalDispatchKey: 'project-assistant:disp-1:att-1'
          },
          {
            runtime: harness.runtime,
            orchestrationCaller: {
              address: hostCoordinatorAddress,
              terminalHandle: null,
              paneKey: null,
              orcaSessionId: hostCoordinatorSessionId,
              sessionId: hostCoordinatorSessionId,
              workspaceId: ''
            }
          }
        )
      )
      expect(harness.createManagedWorktree).toHaveBeenCalledWith(
        expect.objectContaining({
          detach: true,
          baseBranch: 'HEAD',
          setupDecision: 'skip'
        })
      )
      await cleanupEphemeralDetachedWorkerWorktree(harness.runtime, harness.db, receipt.dispatchId)
      expect(removeSpy).toHaveBeenCalledWith(
        expect.stringMatching(/^id:/),
        expect.objectContaining({ force: true, runHooks: false, waitForBackgroundRemoval: true })
      )

      // User's main checkout staged, unstaged, and untracked files remain 100% untouched.
      const afterStatus = await runTaskFolderGit(repoPath, ['status', '--porcelain=v1', '-uall'])
      expect(afterStatus).toBe(beforeStatus)
      expect(await readFile(path.join(repoPath, '.env.local'), 'utf8')).toBe(
        'LOCAL_SECRET=keep-me\n'
      )
    } finally {
      harness.cleanup()
      await rm(tempRoot, { recursive: true, force: true })
    }
  })

  it('settled ephemeral workers clean their worktree on stop only once custody settled, and release retries the cleanup', async () => {
    const harness = setupStructuredReadOnlyFixture({ agent: 'claude' })
    try {
      const removeSpy = vi
        .spyOn(harness.runtime, 'removeManagedWorktree')
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub covers only removal call verification in unit test.
        .mockResolvedValue({ removed: true } as never)
      const hostCoordinatorSessionId = testOrcaSessionId('77777777-7777-4777-8777-777777777777')
      const hostCoordinatorAddress = formatOrcaSessionAddress(hostCoordinatorSessionId)
      const receipt = expectDispatchReceipt(
        await startWorker(
          {
            from: hostCoordinatorAddress,
            repo: 'repo',
            worktree: 'new-detached',
            name: 'pa-inspect-settled',
            spec: 'Inspect clean HEAD snapshot',
            agent: 'claude',
            executionPolicy: 'read-only',
            externalDispatchKey: 'project-assistant:disp-settled:att-1'
          },
          {
            runtime: harness.runtime,
            orchestrationCaller: {
              address: hostCoordinatorAddress,
              terminalHandle: null,
              paneKey: null,
              orcaSessionId: hostCoordinatorSessionId,
              sessionId: hostCoordinatorSessionId,
              workspaceId: ''
            }
          }
        )
      )
      const { db } = harness
      expect(db.beginWorkerStop(receipt.dispatchId, 'stop-epoch').disposition).toBe('stopping')
      expect(db.settleWorkerStop(receipt.dispatchId).state).toBe('stopped')
      const stop = () => harness.call('orchestration.workerStop', { dispatch: receipt.dispatchId })

      // The structured chat still holds the terminal, so a stop of the settled worker must not remove its worktree yet.
      await stop()
      expect(removeSpy).not.toHaveBeenCalled()

      // The chat's durable record still holds custody; settle the released row, then retry through release.
      const resource = db.getWorkerTerminalResourceByOwner(receipt.dispatchId)!
      db.settleDeadWorkerTerminalRelease({
        requestingDispatchId: receipt.dispatchId,
        resourceId: resource.id,
        processIncarnation: resource.process_incarnation!,
        expected: resource,
        output: () => ({
          kind: 'structured_journal',
          content: '',
          archiveSource: '',
          archiveStatus: 'captured'
        })
      })
      await expect(
        harness.call('orchestration.workerRelease', { dispatch: receipt.dispatchId })
      ).resolves.toMatchObject({ state: 'already_released' })
      expect(removeSpy).toHaveBeenCalledWith(
        expect.stringMatching(/^id:/),
        expect.objectContaining({ force: true, runHooks: false, waitForBackgroundRemoval: true })
      )

      await expect(
        harness.call('orchestration.workerRelease', { dispatch: receipt.dispatchId })
      ).resolves.toMatchObject({ state: 'already_released' })
      await stop()
      expect(removeSpy).toHaveBeenCalledTimes(3)
    } finally {
      harness.cleanup()
    }
  })
})
