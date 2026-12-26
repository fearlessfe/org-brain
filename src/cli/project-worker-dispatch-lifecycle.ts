import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ensureProjectFolder } from '../main/project-assistant/project-folder'
import {
  resolveExecutableCommandAsync,
  withCliRuntimeOnPathAsync
} from '../shared/shell/command-resolution/node-cli-command-async-resolution'
import type { StartNativeLocalDispatchInput } from '../shared/project-assistant-host/local-dispatch-executor-types'
import {
  buildCliAgentEnv,
  buildIsolatedMcpConfigJson,
  CliDispatchRecordSchema,
  cleanupEphemeralArtifacts,
  isCliProcessGroupAlive,
  terminateOrphanCliPid,
  type CliDispatchRecord,
  type CliRunGit
} from './project-worker-dispatch-process'
import { journalDirectory, readJournal } from './project-worker-journal'
import { DEFAULT_TERMINATION_GRACE_MS } from './project-worker-process'

export async function resolveTemporaryAgentCommand(agent: StartNativeLocalDispatchInput['agent']) {
  const program = await resolveExecutableCommandAsync(agent)
  if (!program) {
    throw new Error(`The configured ${agent} executable is unavailable.`)
  }
  const env = buildCliAgentEnv('read-only')
  if (agent === 'kimi' && process.env.KIMI_API_KEY) {
    env.KIMI_API_KEY = process.env.KIMI_API_KEY
  }
  return { program, env: await withCliRuntimeOnPathAsync(program, env) }
}

export async function prepareCliDispatchWorkspace(input: {
  runGit: CliRunGit
  dispatchesDir: string
  worktreesDir: string
  nativeDispatchId: string
  startInput: StartNativeLocalDispatchInput
  contextMcpEndpoint?: string | null
}): Promise<{
  worktreePath: string
  outputFile: string
  mcpConfigFile: string
  baseHeadSha: string | null
}> {
  await journalDirectory(input.dispatchesDir)
  const outputFile = join(input.dispatchesDir, `${input.nativeDispatchId}.out.txt`)
  const mcpConfigFile = join(input.dispatchesDir, `${input.nativeDispatchId}.mcp.json`)

  if (input.startInput.localRepoId === null) {
    if (
      input.startInput.action !== 'modify' ||
      input.startInput.executionPolicy !== 'workspace-write'
    ) {
      throw new Error('Invalid folder workspace policy.')
    }
    await writeFile(mcpConfigFile, buildIsolatedMcpConfigJson({}), { mode: 0o600 })
    const worktreePath = input.startInput.projectFolder
      ? await ensureProjectFolder(input.startInput.projectFolder)
      : await mkdtemp(join(tmpdir(), `orca-task-${input.nativeDispatchId}-`))
    return { worktreePath, outputFile, mcpConfigFile, baseHeadSha: null }
  }

  await mkdir(input.worktreesDir, { recursive: true })
  const worktreePath = join(input.worktreesDir, input.startInput.worktreeName)
  if (existsSync(worktreePath)) {
    throw new Error(
      `Dispatch worktree ${worktreePath} already exists; left untouched instead of risking a foreign worktree (fail-closed).`
    )
  }

  if (input.startInput.action === 'inspect') {
    await input.runGit(input.startInput.localRepoId, [
      'worktree',
      'add',
      '--detach',
      worktreePath,
      'HEAD'
    ])
  } else {
    const branch =
      input.startInput.branchName ?? `orca-pa/${input.startInput.dispatchId.slice(0, 8)}`
    await input.runGit(input.startInput.localRepoId, [
      'worktree',
      'add',
      '-B',
      branch,
      worktreePath,
      'HEAD'
    ])
  }

  const baseHeadSha = await input
    .runGit(worktreePath, ['rev-parse', 'HEAD'])
    .then((res) => res.stdout.trim() || null)
    .catch(() => null)
  if (input.startInput.action === 'modify' && !baseHeadSha) {
    throw new Error(
      'Failed to resolve base HEAD SHA for modify worktree (local-worktree-only fail-closed).'
    )
  }

  await writeFile(
    mcpConfigFile,
    buildIsolatedMcpConfigJson({
      contextMcpEndpoint: input.contextMcpEndpoint,
      contextToken: input.startInput.contextToken
    }),
    { mode: 0o600 }
  )

  return { worktreePath, outputFile, mcpConfigFile, baseHeadSha }
}

export const DEFAULT_CLI_GROUP_QUIET_GRACE_MS = 30_000

export async function waitUntilCliGroupQuiet(
  recordFilePath: string,
  initial: CliDispatchRecord,
  options: { quietGraceMs?: number; terminateGraceMs?: number } = {}
): Promise<CliDispatchRecord | null> {
  const quietDeadline =
    Date.now() + Math.max(0, options.quietGraceMs ?? DEFAULT_CLI_GROUP_QUIET_GRACE_MS)
  let latest: CliDispatchRecord | null = initial
  while (
    latest &&
    latest.phase !== 'stopped' &&
    latest.pid !== null &&
    isCliProcessGroupAlive(latest.pid)
  ) {
    if (Date.now() >= quietDeadline) {
      // The leader already exited, so anything left in its process group belongs to this finished dispatch.
      const terminated = await terminateOrphanCliPid(
        {
          pid: latest.pid,
          startedAt: latest.startedAt,
          createdAtMs: latest.pidCreatedAtMs
        },
        options.terminateGraceMs ?? DEFAULT_TERMINATION_GRACE_MS
      )
      return terminated && !isCliProcessGroupAlive(latest.pid) ? latest : null
    }
    await new Promise((r) => setTimeout(r, 80))
    latest = await readJournal(recordFilePath, CliDispatchRecordSchema)
  }
  return latest && latest.phase !== 'stopped' ? latest : null
}

export async function stopCliDispatchesByDispatchId(input: {
  dispatchesDir: string
  dispatchId: string
  reason: string
  stopSingle: (record: CliDispatchRecord, reason: string) => Promise<boolean>
}): Promise<boolean> {
  let entries: string[] = []
  try {
    entries = (await readdir(input.dispatchesDir)).filter((name) => name.endsWith('.json'))
  } catch {
    return true
  }
  let allStopped = true
  for (const file of entries) {
    const parsed = await readJournal(
      join(input.dispatchesDir, file),
      CliDispatchRecordSchema
    ).catch(() => null)
    if (parsed && parsed.dispatchId === input.dispatchId) {
      if (!(await input.stopSingle(parsed, input.reason))) {
        allStopped = false
      }
    }
  }
  return allStopped
}

export async function buildSpawnErrorRecord(
  runGit: CliRunGit,
  record: CliDispatchRecord,
  spawnErrorMessage: string
): Promise<CliDispatchRecord> {
  const failed: CliDispatchRecord = {
    ...record,
    exitCode: null,
    signalCode: null,
    phase: 'failed',
    stageLabel: 'Failed',
    errorMessage: spawnErrorMessage.slice(0, 1000),
    cleanupPending: true
  }
  failed.cleanupPending = !(await cleanupEphemeralArtifacts(runGit, failed))
  return failed
}

export async function sweepPendingCliCleanups(input: {
  dispatchesDir: string
  runGit: CliRunGit
  saveRecord: (record: CliDispatchRecord) => Promise<void>
}): Promise<void> {
  let entries: string[] = []
  try {
    entries = (await readdir(input.dispatchesDir)).filter((name) => name.endsWith('.json'))
  } catch {
    return
  }
  for (const file of entries) {
    const parsed = await readJournal(
      join(input.dispatchesDir, file),
      CliDispatchRecordSchema
    ).catch(() => null)
    if (
      parsed &&
      parsed.cleanupPending &&
      (parsed.phase === 'completed' || parsed.phase === 'failed' || parsed.phase === 'stopped')
    ) {
      if (await cleanupEphemeralArtifacts(input.runGit, parsed)) {
        await input.saveRecord({ ...parsed, cleanupPending: false })
      }
    }
  }
}
