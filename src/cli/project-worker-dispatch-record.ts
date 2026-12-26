import { existsSync, renameSync, writeFileSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import { z } from 'zod'
import type {
  LocalDispatchNativeWorkerSnapshot,
  StartNativeLocalDispatchInput
} from '../shared/project-assistant-host/local-dispatch-executor-types'

const CLI_GIT_TIMEOUT_MS = 120_000

export async function defaultRunGit(
  cwd: string,
  args: string[]
): Promise<{ stdout: string; stderr: string }> {
  const result = await runProcess({
    program: 'git',
    args,
    cwd,
    timeoutMs: CLI_GIT_TIMEOUT_MS,
    maxOutputBytes: 4 * 1024 * 1024
  })
  if (result.code !== 0) {
    throw new Error(`git ${args[0] ?? ''} exited with code ${String(result.code)}`)
  }
  return { stdout: result.stdout, stderr: result.stderr }
}

export const CliDispatchRecordSchema = z.object({
  externalDispatchKey: z.string(),
  nativeDispatchId: z.string(),
  dispatchId: z.string(),
  attemptId: z.string(),
  action: z.enum(['inspect', 'modify']),
  executionPolicy: z.enum(['read-only', 'workspace-write']),
  agent: z.enum(['codex', 'claude', 'kimi', 'pi']),
  repoPath: z.string().nullable(),
  projectFolder: z.literal(true).optional(),
  worktreePath: z.string(),
  worktreeName: z.string(),
  branchName: z.string().nullable(),
  baseHeadSha: z.string().nullable().default(null),
  pid: z.number().int().positive().nullable(),
  pidCreatedAtMs: z.number().int().positive().nullable().default(null),
  startedAt: z.string().min(1).optional(),
  exitCode: z.number().int().nullable().default(null),
  signalCode: z.string().nullable().default(null),
  cleanupPending: z.boolean().default(false),
  phase: z.enum([
    'starting',
    'running',
    'awaiting-approval',
    'awaiting-input',
    'completed',
    'failed',
    'stopped'
  ]),
  stageLabel: z.string().nullable(),
  summaryText: z.string().nullable(),
  diffStats: z
    .object({
      filesChanged: z.number().int().nonnegative(),
      insertions: z.number().int().nonnegative(),
      deletions: z.number().int().nonnegative()
    })
    .nullable(),
  errorMessage: z.string().nullable(),
  outputFile: z.string(),
  mcpConfigFile: z.string().nullable().default(null)
})

export type CliDispatchRecord = z.infer<typeof CliDispatchRecordSchema>

export type CliDispatchAgentProcess = {
  pid?: number
  exitCode: number | null
  signalCode: NodeJS.Signals | null
  outputFlushed?: Promise<void>
  kill(signal?: NodeJS.Signals | number): boolean
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
}

export type CliRunGit = (cwd: string, args: string[]) => Promise<{ stdout: string; stderr: string }>

export function writeCliDispatchRecordSync(filePath: string, record: CliDispatchRecord): void {
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tempPath, JSON.stringify(record), { mode: 0o600 })
  renameSync(tempPath, filePath)
}

export function parseShortStat(raw: string): {
  filesChanged: number
  insertions: number
  deletions: number
} | null {
  const files = /(\d+)\s+files?\s+changed/.exec(raw)
  const ins = /(\d+)\s+insertions?\(\+\)/.exec(raw)
  const del = /(\d+)\s+deletions?\(-\)/.exec(raw)
  if (!files && !ins && !del) {
    return null
  }
  return {
    filesChanged: Number(files?.[1] ?? 0),
    insertions: Number(ins?.[1] ?? 0),
    deletions: Number(del?.[1] ?? 0)
  }
}

export async function readSummaryOutput(outputFile: string): Promise<string | null> {
  try {
    const content = (await readFile(outputFile, 'utf8')).trim()
    return content.length > 0 ? content.slice(-16_000) : null
  } catch {
    return null
  }
}

export async function verifyModifyHeadUnchanged(
  runGit: CliRunGit,
  record: CliDispatchRecord
): Promise<string | null> {
  if (record.repoPath === null || record.action !== 'modify') {
    return null
  }
  if (!record.baseHeadSha) {
    return 'Delivery policy violation: missing base HEAD SHA for local-worktree-only verification.'
  }
  const currentHead = await runGit(record.worktreePath, ['rev-parse', 'HEAD'])
    .then((res) => res.stdout.trim())
    .catch(() => '')
  if (!currentHead) {
    return 'Delivery policy violation: unable to verify worktree HEAD for local-worktree-only policy.'
  }
  if (currentHead !== record.baseHeadSha) {
    return 'Delivery policy violation: agent committed to branch despite local-worktree-only policy.'
  }
  return null
}

export async function cleanupEphemeralArtifacts(
  runGit: CliRunGit,
  record: CliDispatchRecord
): Promise<boolean> {
  let mcpCleaned = true
  if (record.mcpConfigFile) {
    await rm(record.mcpConfigFile, { force: true }).catch(() => {})
    mcpCleaned = !existsSync(record.mcpConfigFile)
  }
  if (record.projectFolder) {
    return mcpCleaned
  }
  if (record.repoPath === null) {
    const directory = resolve(record.worktreePath)
    if (
      dirname(directory) !== resolve(tmpdir()) ||
      !/^[a-f0-9]{32}$/.test(record.nativeDispatchId) ||
      !basename(directory).startsWith(`orca-task-${record.nativeDispatchId}-`)
    ) {
      return false
    }
    await rm(directory, { recursive: true, force: true }).catch(() => {})
    return mcpCleaned && !existsSync(directory)
  }
  if (record.action !== 'inspect') {
    return mcpCleaned
  }
  let gitRemoved = false
  try {
    await runGit(record.repoPath, ['worktree', 'remove', '--force', record.worktreePath])
    gitRemoved = true
  } catch {
    await rm(record.worktreePath, { recursive: true, force: true }).catch(() => {})
    gitRemoved = await runGit(record.repoPath, ['worktree', 'prune'])
      .then(() => true)
      .catch(() => false)
  }
  return mcpCleaned && gitRemoved && !existsSync(record.worktreePath)
}

export function buildInitialCliDispatchRecord(input: {
  startInput: StartNativeLocalDispatchInput
  nativeDispatchId: string
  worktreePath: string
  baseHeadSha: string | null
  outputFile: string
  mcpConfigFile: string
}): CliDispatchRecord {
  const { startInput } = input
  return {
    externalDispatchKey: startInput.externalDispatchKey,
    nativeDispatchId: input.nativeDispatchId,
    dispatchId: startInput.dispatchId,
    attemptId: startInput.attemptId,
    action: startInput.action,
    executionPolicy: startInput.executionPolicy,
    agent: startInput.agent,
    repoPath: startInput.localRepoId,
    ...(startInput.projectFolder && { projectFolder: true as const }),
    worktreePath: input.worktreePath,
    worktreeName: startInput.worktreeName,
    branchName: startInput.branchName,
    baseHeadSha: input.baseHeadSha,
    pid: null,
    pidCreatedAtMs: null,
    exitCode: null,
    signalCode: null,
    cleanupPending: false,
    phase: 'starting',
    stageLabel: 'Starting headless worker',
    summaryText: null,
    diffStats: null,
    errorMessage: null,
    outputFile: input.outputFile,
    mcpConfigFile: input.mcpConfigFile
  }
}

export async function buildSettledCliDispatchRecord(input: {
  runGit: CliRunGit
  record: CliDispatchRecord
  exitCode: number | null
  signalCode: string | null
  fromRecovery: boolean
}): Promise<CliDispatchRecord> {
  const { runGit, record, exitCode, signalCode, fromRecovery } = input
  const cleanSuccess = exitCode === 0 && signalCode === null
  const summary = await readSummaryOutput(record.outputFile)
  const headViolation = cleanSuccess ? await verifyModifyHeadUnchanged(runGit, record) : null
  const diffStats =
    record.repoPath !== null && record.action === 'modify'
      ? await runGit(record.worktreePath, ['diff', '--shortstat'])
          .then((res) => parseShortStat(res.stdout))
          .catch(() => null)
      : null
  const succeeded = cleanSuccess && headViolation === null
  const errorFallback = fromRecovery
    ? record.phase === 'starting' && record.pid === null
      ? 'Worker crashed during startup before recording process identity; outcome unknown.'
      : 'Headless CLI worker exited while host was offline; exit status unknown.'
    : (summary ?? `Agent exited with code ${String(exitCode ?? signalCode ?? 'unknown')}`).slice(
        0,
        1000
      )
  const settled: CliDispatchRecord = {
    ...record,
    exitCode,
    signalCode,
    phase: succeeded ? 'completed' : 'failed',
    stageLabel: succeeded
      ? 'Completed'
      : fromRecovery
        ? 'Exited without verified success'
        : 'Failed',
    summaryText: succeeded ? (summary ?? 'Completed on remote CLI host.') : summary,
    diffStats,
    errorMessage: headViolation ?? (succeeded ? null : errorFallback),
    cleanupPending: record.action === 'inspect'
  }
  settled.cleanupPending = !(await cleanupEphemeralArtifacts(runGit, settled))
  return settled
}

export function toCliDispatchSnapshot(
  record: CliDispatchRecord
): LocalDispatchNativeWorkerSnapshot {
  return {
    nativeDispatchId: record.nativeDispatchId,
    taskId: record.dispatchId,
    runId: record.attemptId,
    worktreeId: record.repoPath === null ? null : record.worktreePath,
    sessionId: null,
    phase: record.phase,
    stageLabel: record.stageLabel,
    summaryText: record.summaryText,
    diffStats: record.diffStats,
    errorMessage: record.errorMessage
  }
}
