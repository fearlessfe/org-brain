import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { spawnProcess } from '@orca/process-host'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readWindowsProcessCreationTime } from '../main/windows/windows-process-table'
import { createCliLocalDispatchExecutor } from './project-worker-dispatch-executor'
import {
  buildCliAgentEnv,
  buildCliAgentInvocation,
  buildIsolatedMcpConfigJson,
  terminateOrphanCliPid,
  type CliDispatchAgentProcess
} from './project-worker-dispatch-process'
import { parseInlineRepoMappings, resolveCliWorkerRepositories } from './project-worker-repo-map'
import type * as processHostModule from '@orca/process-host'
import type * as dispatchProcessModule from './project-worker-dispatch-process'

const execFileAsync = promisify(execFile)

const realProcessHost = vi.hoisted(
  (): {
    spawnProcess?: typeof processHostModule.spawnProcess
  } => ({})
)

vi.mock('@orca/process-host', async (importOriginal) => {
  const actual = await importOriginal<typeof processHostModule>()
  realProcessHost.spawnProcess = actual.spawnProcess
  return { ...actual, spawnProcess: vi.fn(actual.spawnProcess) }
})

vi.mock('../main/windows/windows-process-table', () => ({
  readWindowsProcessCreationTime: vi.fn()
}))
vi.mock('@orca/process-host/process-tree-kill-gate', () => ({
  admitProcessTreeKill: () => true
}))

// Tests opt pids into a never-quiet process group; every other pid keeps real group probing.
const stickyGroupPids = vi.hoisted(() => new Set<number>())

vi.mock('./project-worker-dispatch-process', async (importOriginal) => {
  const actual = await importOriginal<typeof dispatchProcessModule>()
  return {
    ...actual,
    isCliProcessGroupAlive: (pid: number) =>
      stickyGroupPids.has(pid) || actual.isCliProcessGroupAlive(pid)
  }
})

function stubAgentProcess(pid?: number): EventEmitter & CliDispatchAgentProcess {
  return Object.assign(new EventEmitter(), {
    pid,
    exitCode: null,
    signalCode: null,
    kill: () => true
  })
}

function mockCodexSpawn(
  handler: (input: {
    worktreePath: string
    outputFile: string
    mcpConfigFile?: string
  }) => CliDispatchAgentProcess
): void {
  vi.mocked(spawnProcess).mockImplementation((options) => {
    const args = options.args ?? []
    const argAfter = (flag: string) => {
      const index = args.indexOf(flag)
      return index !== -1 ? args[index + 1] : undefined
    }
    const outputFile = argAfter('--output-last-message')
    if (!options.cwd || !outputFile) {
      throw new Error('Expected a codex dispatch with a worktree and output file')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the executor consumes only the CliDispatchAgentProcess subset supplied by this system-boundary stub.
    return handler({
      worktreePath: options.cwd,
      outputFile,
      mcpConfigFile: argAfter('--mcp-config')
    }) as unknown as ReturnType<typeof spawnProcess>
  })
}

const spawnRealProcess: typeof spawnProcess = (options) => {
  if (!realProcessHost.spawnProcess) {
    throw new Error('Real process host was not initialized')
  }
  return realProcessHost.spawnProcess(options)
}

async function initRealGitRepo(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true })
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: dir })
  await execFileAsync('git', ['config', 'user.email', 'test@orca.local'], { cwd: dir })
  await execFileAsync('git', ['config', 'user.name', 'Orca Test'], { cwd: dir })
  await writeFile(join(dir, 'README.md'), 'initial\n', 'utf8')
  await execFileAsync('git', ['add', 'README.md'], { cwd: dir })
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: dir })
}

describe('Phase 3b headless CLI v2 local dispatch executor', () => {
  const cleanups: (() => Promise<void>)[] = []

  beforeEach(() => {
    vi.mocked(spawnProcess).mockImplementation(spawnRealProcess)
  })

  afterEach(async () => {
    stickyGroupPids.clear()
    vi.restoreAllMocks()
    vi.useRealTimers()
    while (cleanups.length > 0) {
      await cleanups.pop()?.()
    }
  })

  it('runs read-only inspect in a detached HEAD worktree without touching dirty main checkout and cleans up on completion', async () => {
    const base = await mkdtemp(join(tmpdir(), 'orca-cli-v2-inspect-'))
    cleanups.push(() => rm(base, { recursive: true, force: true }))
    const repoDir = join(base, 'repo')
    const rootDir = join(base, 'worker-root')
    await initRealGitRepo(repoDir)

    await writeFile(join(repoDir, 'staged.txt'), 'staged\n', 'utf8')
    await execFileAsync('git', ['add', 'staged.txt'], { cwd: repoDir })
    await writeFile(join(repoDir, 'README.md'), 'unstaged edit\n', 'utf8')
    await writeFile(join(repoDir, 'untracked-secret.env'), 'SECRET=1\n', 'utf8')
    const beforeStatus = (
      await execFileAsync('git', ['status', '--porcelain=v1', '-uall'], { cwd: repoDir })
    ).stdout

    let inspectedWorktreePath = ''
    let capturedMcpFile: string | null | undefined = null
    mockCodexSpawn(({ worktreePath, outputFile, mcpConfigFile }) => {
      inspectedWorktreePath = worktreePath
      capturedMcpFile = mcpConfigFile
      const emitter = stubAgentProcess()
      void writeFile(outputFile, 'Read-only diagnosis complete.', 'utf8').then(() => {
        emitter.exitCode = 0
        emitter.emit('exit', 0, null)
        emitter.emit('close', 0, null)
      })
      return emitter
    })
    const executor = createCliLocalDispatchExecutor({
      root: rootDir,
      contextMcpEndpoint: 'https://cloud.example.test/v1/project-assistant/room-cli/mcp'
    })

    const started = await executor.startDispatch({
      dispatchId: '44444444-5555-4666-8777-888888888888',
      attemptId: '99999999-9999-4999-8999-999999999999',
      externalDispatchKey: 'project-assistant:44444444:99999999',
      action: 'inspect',
      executionPolicy: 'read-only',
      agent: 'codex',
      localRepoId: repoDir,
      hooksTrusted: false,
      worktreeName: 'pa-44444444',
      branchName: null,
      taskTitle: 'Inspect auth',
      taskPrompt: 'Check auth flow.',
      contextToken: 'a'.repeat(64)
    })

    expect(inspectedWorktreePath).not.toBe(repoDir)
    expect(existsSync(join(inspectedWorktreePath, 'untracked-secret.env'))).toBe(false)

    await vi.waitFor(async () => {
      const obs = await executor.observeDispatch(started.nativeDispatchId, 'inspect')
      expect(obs?.phase).toBe('completed')
      expect(obs?.summaryText).toBe('Read-only diagnosis complete.')
    })

    expect(existsSync(inspectedWorktreePath)).toBe(false)
    if (capturedMcpFile) {
      expect(existsSync(capturedMcpFile)).toBe(false)
    }
    const afterStatus = (
      await execFileAsync('git', ['status', '--porcelain=v1', '-uall'], { cwd: repoDir })
    ).stdout
    expect(afterStatus).toBe(beforeStatus)
    expect(await readFile(join(repoDir, 'untracked-secret.env'), 'utf8')).toBe('SECRET=1\n')
  })

  it('hardens read-only invocations, isolates options with --, and strips delivery credentials', async () => {
    const base = await mkdtemp(join(tmpdir(), 'orca-cli-v2-failclosed-'))
    cleanups.push(() => rm(base, { recursive: true, force: true }))
    const executor = createCliLocalDispatchExecutor({ root: join(base, 'root') })

    await expect(
      executor.startDispatch({
        dispatchId: '44444444-5555-4666-8777-888888888888',
        attemptId: '99999999-9999-4999-8999-999999999999',
        externalDispatchKey: 'project-assistant:44444444:failclosed',
        action: 'inspect',
        executionPolicy: 'read-only',
        agent: 'kimi',
        localRepoId: base,
        hooksTrusted: false,
        worktreeName: 'pa-44444444',
        branchName: null,
        taskTitle: 'Inspect',
        taskPrompt: 'Inspect'
      })
    ).rejects.toThrow(/fail-closed/i)

    const optionLikePrompt = '--dangerously-skip-permissions inspect auth'
    const claudeRo = buildCliAgentInvocation({
      agent: 'claude',
      executionPolicy: 'read-only',
      taskPrompt: optionLikePrompt,
      outputFile: '/tmp/out.txt',
      mcpConfigFile: '/tmp/isolated.mcp.json',
      hasContextToken: true
    })
    expect(claudeRo.args).toContain('--strict-mcp-config')
    expect(claudeRo.args).toContain('--settings')
    expect(claudeRo.args).toContain('{"disableAllHooks":true}')
    expect(claudeRo.args).toContain('mcp__orca_task__get_task_context')
    expect(claudeRo.args.slice(-2)).toEqual(['--', optionLikePrompt])

    const codexRo = buildCliAgentInvocation({
      agent: 'codex',
      executionPolicy: 'read-only',
      taskPrompt: optionLikePrompt,
      outputFile: '/tmp/out.txt',
      contextMcpEndpoint: 'https://cloud.example.test/v1/project-assistant/room-cli/mcp',
      hasContextToken: true
    })
    expect(codexRo.args).toContain('mcp_servers={}')
    expect(codexRo.args).toContain(
      'mcp_servers.orca_task.bearer_token_env_var="ORCA_CONTEXT_TOKEN"'
    )
    expect(codexRo.args.slice(-2)).toEqual(['--', optionLikePrompt])

    const kimiMod = buildCliAgentInvocation({
      agent: 'kimi',
      executionPolicy: 'workspace-write',
      taskPrompt: optionLikePrompt,
      outputFile: '/tmp/out.txt'
    })
    expect(kimiMod.args).toEqual([`--prompt=${optionLikePrompt}`])

    const mcpJson = JSON.parse(
      buildIsolatedMcpConfigJson({
        contextMcpEndpoint: 'https://cloud.example.test/v1/project-assistant/room-cli/mcp',
        contextToken: 'tok-123'
      })
    )
    expect(mcpJson.mcpServers.orca_task.headers.Authorization).toBe('Bearer tok-123')

    vi.stubEnv('PROJECT_SECRET_CONNECTOR_TOKEN', 'top-secret-value')
    vi.stubEnv('GH_TOKEN', 'ghp_secret')
    const roEnv = buildCliAgentEnv('read-only', 'ctx-tok')
    expect(roEnv.PROJECT_SECRET_CONNECTOR_TOKEN).toBeUndefined()
    expect(roEnv.ORCA_CONTEXT_TOKEN).toBe('ctx-tok')

    const modEnv = buildCliAgentEnv('workspace-write', 'ctx-tok')
    expect(modEnv.GH_TOKEN).toBeUndefined()
    expect(modEnv.GIT_TERMINAL_PROMPT).toBe('0')
    expect(modEnv.ORCA_CONTEXT_TOKEN).toBe('ctx-tok')
  })

  it('never emits a hook-capable claude modify invocation for an untrusted repository', () => {
    const base = {
      agent: 'claude' as const,
      executionPolicy: 'workspace-write' as const,
      taskPrompt: 'Patch auth.',
      outputFile: '/tmp/out.txt'
    }
    const untrusted = buildCliAgentInvocation({ ...base, hooksTrusted: false })
    expect(untrusted.args).toContain('--settings')
    expect(untrusted.args).toContain('{"disableAllHooks":true}')
    const trustUnspecified = buildCliAgentInvocation(base)
    expect(trustUnspecified.args).toContain('{"disableAllHooks":true}')
    const trusted = buildCliAgentInvocation({ ...base, hooksTrusted: true })
    expect(trusted.args).not.toContain('--settings')
    expect(trusted.args).not.toContain('{"disableAllHooks":true}')
  })

  it('treats a live Windows pid with a different creation time as reused without signalling it', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
      if (signal === 0) {
        return true
      }
      throw new Error('unexpected raw process signal')
    })
    vi.mocked(readWindowsProcessCreationTime).mockReturnValue(200)

    await expect(
      terminateOrphanCliPid(
        { pid: 424242, startedAt: new Date().toISOString(), createdAtMs: 100 },
        0
      )
    ).resolves.toBe(true)
  })

  it('fails modify dispatch if agent violates local-worktree-only by advancing HEAD', async () => {
    const base = await mkdtemp(join(tmpdir(), 'orca-cli-v2-head-'))
    cleanups.push(() => rm(base, { recursive: true, force: true }))
    const repoDir = join(base, 'repo')
    const rootDir = join(base, 'worker-root')
    await initRealGitRepo(repoDir)

    mockCodexSpawn(({ worktreePath, outputFile }) => {
      const emitter = stubAgentProcess()
      void (async () => {
        await writeFile(join(worktreePath, 'README.md'), 'committed violation\n', 'utf8')
        await execFileAsync('git', ['add', 'README.md'], { cwd: worktreePath })
        await execFileAsync('git', ['commit', '-m', 'disallowed commit'], { cwd: worktreePath })
        await writeFile(outputFile, 'I committed the fix.', 'utf8')
        emitter.exitCode = 0
        emitter.emit('exit', 0, null)
        emitter.emit('close', 0, null)
      })()
      return emitter
    })
    const executor = createCliLocalDispatchExecutor({ root: rootDir })

    const started = await executor.startDispatch({
      dispatchId: '77777777-7777-4777-8777-777777777777',
      attemptId: '88888888-8888-4888-8888-888888888888',
      externalDispatchKey: 'project-assistant:77777777:88888888',
      action: 'modify',
      executionPolicy: 'workspace-write',
      agent: 'codex',
      localRepoId: repoDir,
      hooksTrusted: false,
      worktreeName: 'pa-77777777',
      branchName: 'orca-pa/77777777',
      taskTitle: 'Patch auth',
      taskPrompt: 'Edit README without committing.'
    })

    await vi.waitFor(async () => {
      const obs = await executor.observeDispatch(started.nativeDispatchId, 'modify')
      expect(obs?.phase).toBe('failed')
      expect(obs?.errorMessage).toMatch(/local-worktree-only/i)
    })
  })

  it('does not infer success on crash recovery without recorded exitCode and supports stopByDispatchId', async () => {
    const base = await mkdtemp(join(tmpdir(), 'orca-cli-v2-recover-'))
    cleanups.push(() => rm(base, { recursive: true, force: true }))
    const repoDir = join(base, 'repo')
    const rootDir = join(base, 'worker-root')
    await initRealGitRepo(repoDir)

    const dispatchId = '55555555-5555-4555-8555-555555555555'
    const spawnAgent = vi.fn(({ worktreePath }: { worktreePath: string }) =>
      spawnRealProcess({
        program: process.execPath,
        args: ['-e', 'setInterval(() => {}, 1000)'],
        cwd: worktreePath,
        stdio: 'ignore',
        detached: true
      })
    )
    mockCodexSpawn(spawnAgent)
    const executor = createCliLocalDispatchExecutor({
      root: rootDir,
      terminationGraceMs: 200
    })

    const input = {
      dispatchId,
      attemptId: '66666666-6666-4666-8666-666666666666',
      externalDispatchKey: `project-assistant:${dispatchId}:66666666`,
      action: 'modify' as const,
      executionPolicy: 'workspace-write' as const,
      agent: 'codex' as const,
      localRepoId: repoDir,
      hooksTrusted: false,
      worktreeName: 'pa-55555555',
      branchName: 'orca-pa/55555555',
      taskTitle: 'Modify auth',
      taskPrompt: 'Patch lock.'
    }

    const first = await executor.startDispatch(input)
    const duplicate = await executor.startDispatch(input)
    expect(spawnAgent).toHaveBeenCalledTimes(1)
    expect(duplicate.nativeDispatchId).toBe(first.nativeDispatchId)

    // stopByDispatchId stops the live record even without nativeDispatchId.
    const stopped = await executor.stopByDispatchId!(dispatchId, 'host-revoked')
    expect(stopped).toBe(true)
    const after = await executor.observeDispatch(first.nativeDispatchId, 'modify')
    expect(after?.phase).toBe('stopped')

    // Simulate crash recovery of a dead process with output present but exitCode === null.
    const crashedId = 'crashed-record-id'
    const dispatchesDir = join(rootDir, 'v2-dispatches')
    const outPath = join(dispatchesDir, `${crashedId}.out.txt`)
    await writeFile(outPath, 'partial error output', 'utf8')
    await writeFile(
      join(dispatchesDir, `${crashedId}.json`),
      JSON.stringify({
        externalDispatchKey: 'project-assistant:dead:1',
        nativeDispatchId: crashedId,
        dispatchId: '11111111-1111-4111-8111-111111111111',
        attemptId: '22222222-2222-4222-8222-222222222222',
        action: 'modify',
        executionPolicy: 'workspace-write',
        agent: 'codex',
        repoPath: repoDir,
        worktreePath: repoDir,
        worktreeName: 'pa-dead',
        branchName: 'orca-pa/dead',
        baseHeadSha: null,
        pid: 99999999,
        exitCode: null,
        signalCode: null,
        cleanupPending: false,
        phase: 'running',
        stageLabel: 'Running',
        summaryText: null,
        diffStats: null,
        errorMessage: null,
        outputFile: outPath,
        mcpConfigFile: null
      }),
      'utf8'
    )
    const recovered = await executor.observeDispatch(crashedId, 'modify')
    expect(recovered?.phase).toBe('failed')
    expect(recovered?.errorMessage).toMatch(/exit status unknown/i)
  })

  it('validates Git repositories in CLI repository mappings and rejects invalid UUIDs', async () => {
    const base = await mkdtemp(join(tmpdir(), 'orca-cli-v2-map-'))
    cleanups.push(() => rm(base, { recursive: true, force: true }))
    const repoDir = join(base, 'repo')
    const plainDir = join(base, 'not-a-git-repo')
    await initRealGitRepo(repoDir)
    await mkdir(plainDir, { recursive: true })
    const repoId = '33333333-3333-4333-8333-333333333333'
    const plainId = '44444444-4444-4444-8444-444444444444'

    expect(() => parseInlineRepoMappings('not-a-uuid=/tmp/foo', base)).toThrow(/UUID/i)
    const resolved = await resolveCliWorkerRepositories({
      root: join(base, 'worker-root'),
      cwd: base,
      repoFlag: `${repoId}=${repoDir},${plainId}=${plainDir}`
    })
    expect(resolved).toHaveLength(1)
    expect(resolved[0]?.cloudRepositoryId).toBe(repoId)
  })

  it('defers settlement/cleanup until helper processes exit, handles async spawn errors, and sweeps pending cleanups', async () => {
    const base = await mkdtemp(join(tmpdir(), 'orca-cli-v2-group-'))
    cleanups.push(() => rm(base, { recursive: true, force: true }))
    const repoDir = join(base, 'repo')
    const rootDir = join(base, 'worker-root')
    await initRealGitRepo(repoDir)

    if (process.platform !== 'win32') {
      let wtPath = ''
      let outPath = ''
      mockCodexSpawn(({ worktreePath, outputFile }) => {
        wtPath = worktreePath
        outPath = outputFile
        return spawnRealProcess({
          program: process.execPath,
          args: [
            '-e',
            `const { spawn } = require('node:child_process'); const { writeFileSync } = require('node:fs'); writeFileSync(${JSON.stringify(outputFile)}, 'leader done'); const h = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); writeFileSync(${JSON.stringify(`${outputFile}.helper.pid`)}, String(h.pid)); h.unref(); process.exit(0);`
          ],
          cwd: worktreePath,
          stdio: 'ignore',
          detached: true
        })
      })
      const groupExecutor = createCliLocalDispatchExecutor({ root: rootDir })

      const started = await groupExecutor.startDispatch({
        dispatchId: 'aaaa1111-1111-4111-8111-111111111111',
        attemptId: 'bbbb1111-1111-4111-8111-111111111111',
        externalDispatchKey: 'project-assistant:aaaa1111:bbbb1111',
        action: 'inspect',
        executionPolicy: 'read-only',
        agent: 'codex',
        localRepoId: repoDir,
        hooksTrusted: false,
        worktreeName: 'pa-helper-group',
        branchName: null,
        taskTitle: 'Inspect with helper',
        taskPrompt: 'Check helper lifecycle.'
      })

      // The leader is done; its helper keeps the dispatch running and the worktree intact.
      await vi.waitFor(() => expect(existsSync(outPath)).toBe(true))
      const mid = await groupExecutor.observeDispatch(started.nativeDispatchId, 'inspect')
      expect(mid?.phase).toBe('running')
      expect(existsSync(wtPath)).toBe(true)

      const helperPid = Number(await readFile(`${outPath}.helper.pid`, 'utf8'))
      process.kill(helperPid, 'SIGTERM')
      await vi.waitFor(
        async () => {
          const done = await groupExecutor.observeDispatch(started.nativeDispatchId, 'inspect')
          expect(done?.phase).toBe('completed')
        },
        { timeout: 5000 }
      )
      expect(existsSync(wtPath)).toBe(false)
    }

    // Async spawn error (e.g. ENOENT) settles cleanly as failed instead of throwing unhandled error.
    mockCodexSpawn(() => {
      const emitter = stubAgentProcess()
      queueMicrotask(() => emitter.emit('error', new Error('spawn codex ENOENT')))
      return emitter
    })
    const errExecutor = createCliLocalDispatchExecutor({ root: rootDir })
    const errStarted = await errExecutor.startDispatch({
      dispatchId: 'cccc1111-1111-4111-8111-111111111111',
      attemptId: 'dddd1111-1111-4111-8111-111111111111',
      externalDispatchKey: 'project-assistant:cccc1111:dddd1111',
      action: 'inspect',
      executionPolicy: 'read-only',
      agent: 'codex',
      localRepoId: repoDir,
      hooksTrusted: false,
      worktreeName: 'pa-spawn-err',
      branchName: null,
      taskTitle: 'Missing binary',
      taskPrompt: 'Inspect'
    })
    await vi.waitFor(async () => {
      const obs = await errExecutor.observeDispatch(errStarted.nativeDispatchId, 'inspect')
      expect(obs?.phase).toBe('failed')
      expect(obs?.errorMessage).toMatch(/ENOENT/)
    })

    // sweepPendingCleanups retries and clears cleanupPending artifacts on terminal records.
    const staleMcp = join(rootDir, 'v2-dispatches', 'stale-cleanup.mcp.json')
    await writeFile(staleMcp, '{"mcpServers":{}}', 'utf8')
    await writeFile(
      join(rootDir, 'v2-dispatches', 'stale-cleanup.json'),
      JSON.stringify({
        externalDispatchKey: 'project-assistant:stale:1',
        nativeDispatchId: 'stale-cleanup',
        dispatchId: 'eeee1111-1111-4111-8111-111111111111',
        attemptId: 'ffff1111-1111-4111-8111-111111111111',
        action: 'modify',
        executionPolicy: 'workspace-write',
        agent: 'codex',
        repoPath: repoDir,
        worktreePath: repoDir,
        worktreeName: 'pa-stale',
        branchName: 'orca-pa/stale',
        baseHeadSha: null,
        pid: null,
        exitCode: 0,
        signalCode: null,
        cleanupPending: true,
        phase: 'completed',
        stageLabel: 'Completed',
        summaryText: 'Done',
        diffStats: null,
        errorMessage: null,
        outputFile: join(rootDir, 'v2-dispatches', 'stale-cleanup.out.txt'),
        mcpConfigFile: staleMcp
      }),
      'utf8'
    )
    await errExecutor.sweepPendingCleanups?.()
    expect(existsSync(staleMcp)).toBe(false)
  })

  it('keeps the dispatch running and worktree intact when the process group cannot be proven quiet', async () => {
    const base = await mkdtemp(join(tmpdir(), 'orca-cli-v2-stuck-group-'))
    cleanups.push(() => rm(base, { recursive: true, force: true }))
    const repoDir = join(base, 'repo')
    const rootDir = join(base, 'worker-root')
    await initRealGitRepo(repoDir)
    vi.useFakeTimers()

    const unassignablePid = 2_000_000_000
    let wtPath = ''
    let outPath = ''
    mockCodexSpawn(({ worktreePath, outputFile }) => {
      wtPath = worktreePath
      outPath = outputFile
      const emitter = stubAgentProcess(unassignablePid)
      void writeFile(outputFile, 'leader finished', 'utf8').then(() => {
        emitter.exitCode = 0
        emitter.emit('exit', 0, null)
        emitter.emit('close', 0, null)
      })
      return emitter
    })
    const executor = createCliLocalDispatchExecutor({ root: rootDir })

    stickyGroupPids.add(unassignablePid)
    const started = await executor.startDispatch({
      dispatchId: 'aaaa2222-2222-4222-8222-222222222222',
      attemptId: 'bbbb2222-2222-4222-8222-222222222222',
      externalDispatchKey: 'project-assistant:aaaa2222:bbbb2222',
      action: 'inspect',
      executionPolicy: 'read-only',
      agent: 'codex',
      localRepoId: repoDir,
      hooksTrusted: false,
      worktreeName: 'pa-stuck-group',
      branchName: null,
      taskTitle: 'Inspect with stuck group',
      taskPrompt: 'Check stuck group settlement.'
    })

    await vi.waitFor(() => expect(existsSync(outPath)).toBe(true))
    await vi.advanceTimersByTimeAsync(31_000)
    const current = await executor.observeDispatch(started.nativeDispatchId, 'inspect')
    expect(current?.phase).toBe('running')
    expect(existsSync(wtPath)).toBe(true)
  })
})
