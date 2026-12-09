import { randomUUID } from 'node:crypto'
import { link, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { uptime } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { runProcess } from '@orca/process-host'
import { admitProcessTreeKill } from '@orca/process-host/process-tree-kill-gate'
import { posixProcessGroupQuiet } from '@orca/process-host/process-tree-termination'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { WINDOWS_TASKKILL_WAIT_MS } from '@orca/process-host/windows-tree-kill'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { DEFAULT_DESKTOP_TERMINATION_GRACE_MS } from './desktop-execution-host-process'

const QUIESCENCE_POLL_MS = 25
const FORCE_KILL_WAIT_MS = 2_000
const REBOOT_CLOCK_SKEW_MS = 5_000
const PROCESS_JOURNAL_FILE = 'process.json'

export const DesktopRunProcessJournalSchema = lazyZodSchema(() =>
  z
    .object({
      runId: z.string().uuid(),
      hostId: z.string().min(1).max(256),
      pid: z.number().int().positive(),
      pgid: z.number().int().positive().nullable(),
      platform: z.string().min(1).max(64),
      startedAt: z.string().min(1).max(64),
      creationTimeMs: z.number().int().positive().optional(),
      stoppedAt: z.string().min(1).max(64).optional()
    })
    .strict()
)

export type DesktopRunProcessJournalRecord = z.infer<typeof DesktopRunProcessJournalSchema>

export type DesktopOrphanProcessReconcileResult =
  | { kind: 'missing' }
  | { kind: 'already-stopped'; record: DesktopRunProcessJournalRecord }
  | { kind: 'stopped-now'; record: DesktopRunProcessJournalRecord }
  | { kind: 'failed-to-stop'; record: DesktopRunProcessJournalRecord }

function isFsError(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !isFsError(error, 'ESRCH')
  }
}

export function posixGroupExists(pid: number): boolean {
  try {
    process.kill(-pid, 0)
    return true
  } catch (error) {
    return !isFsError(error, 'ESRCH')
  }
}

function trySignal(targetPid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(targetPid, signal)
  } catch {
    /* already exited */
  }
}

let cachedSelfPgid: Promise<number | null> | undefined

function readSelfPosixPgid(): Promise<number | null> {
  if (process.platform === 'win32') {
    return Promise.resolve(null)
  }
  cachedSelfPgid ??= runProcess({
    program: 'ps',
    args: ['-o', 'pgid=', '-p', String(process.pid)],
    timeoutMs: FORCE_KILL_WAIT_MS
  })
    .then((res) => {
      const parsed = Number.parseInt(res.stdout.trim(), 10)
      return res.code === 0 && Number.isInteger(parsed) && parsed > 0 ? parsed : null
    })
    .catch(() => null)
  return cachedSelfPgid
}

async function readProcessJournal(runDir: string): Promise<DesktopRunProcessJournalRecord | null> {
  try {
    const raw = await readFile(path.join(runDir, PROCESS_JOURNAL_FILE), 'utf8')
    return DesktopRunProcessJournalSchema.parse(JSON.parse(raw))
  } catch {
    return null
  }
}

async function writeAtomicJson(filePath: string, value: unknown, replace: boolean): Promise<void> {
  const temp = `${filePath}.${randomUUID()}`
  try {
    await writeFile(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
    await (replace ? rename(temp, filePath) : link(temp, filePath))
  } catch (error) {
    if (!replace && isFsError(error, 'EEXIST')) {
      return
    }
    throw error
  } finally {
    await rm(temp, { force: true }).catch(() => {})
  }
}

export async function writeDesktopRunProcessJournal(
  journalDir: string,
  input: { runId: string; hostId: string; pid: number }
): Promise<void> {
  if (!Number.isInteger(input.pid) || input.pid <= 1) {
    return
  }
  const record: DesktopRunProcessJournalRecord = {
    runId: input.runId,
    hostId: input.hostId,
    pid: input.pid,
    pgid: process.platform === 'win32' ? null : input.pid,
    platform: process.platform,
    startedAt: new Date().toISOString()
  }
  await mkdir(journalDir, { mode: 0o700, recursive: true })
  await writeAtomicJson(path.join(journalDir, PROCESS_JOURNAL_FILE), record, true)
}

export async function markDesktopRunProcessJournalStopped(
  journalDir: string
): Promise<DesktopRunProcessJournalRecord | null> {
  const existing = await readProcessJournal(journalDir)
  if (!existing || existing.stoppedAt) {
    return existing
  }
  const updated = { ...existing, stoppedAt: new Date().toISOString() }
  await writeAtomicJson(path.join(journalDir, PROCESS_JOURNAL_FILE), updated, true).catch(() => {})
  return updated
}

async function waitUntilGroupQuiet(pgid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + Math.max(0, timeoutMs)
  while (Date.now() < deadline) {
    if (await posixProcessGroupQuiet(pgid)) {
      return true
    }
    await delay(Math.min(QUIESCENCE_POLL_MS, Math.max(1, deadline - Date.now())))
  }
  return await posixProcessGroupQuiet(pgid)
}

async function terminateOrphanedPosixTree(
  record: DesktopRunProcessJournalRecord,
  graceMs: number
): Promise<boolean> {
  if (record.pid <= 1 || record.pid === process.pid || record.pid === process.ppid) {
    return false
  }
  const selfPgid = await readSelfPosixPgid()
  const pgid = record.pgid && record.pgid > 1 ? record.pgid : record.pid
  if (pgid <= 1 || pgid === process.pid || (selfPgid !== null && pgid === selfPgid)) {
    return false
  }
  const hasGroup = posixGroupExists(pgid)
  if (!hasGroup && !isPidAlive(record.pid)) {
    return true
  }
  trySignal(hasGroup ? -pgid : record.pid, 'SIGTERM')
  if (await waitUntilGroupQuiet(pgid, graceMs)) {
    return true
  }
  if (posixGroupExists(pgid)) {
    trySignal(-pgid, 'SIGKILL')
  }
  if (isPidAlive(record.pid)) {
    trySignal(record.pid, 'SIGKILL')
  }
  return await waitUntilGroupQuiet(pgid, FORCE_KILL_WAIT_MS)
}

async function terminateOrphanedWindowsTree(
  record: DesktopRunProcessJournalRecord
): Promise<boolean> {
  if (record.pid <= 1 || record.pid === process.pid || record.pid === process.ppid) {
    return false
  }
  if (!isPidAlive(record.pid)) {
    return true
  }
  if (
    !admitProcessTreeKill({
      pid: record.pid,
      site: 'run-process-tree',
      scope: 'win-taskkill-tree'
    })
  ) {
    trySignal(record.pid, 'SIGKILL')
    return false
  }
  const killed = await runProcess({
    program: windowsSystem32Binary('taskkill.exe'),
    args: ['/pid', String(record.pid), '/t', '/f'],
    timeoutMs: WINDOWS_TASKKILL_WAIT_MS
  }).catch(() => null)
  if (killed?.code !== 0) {
    trySignal(record.pid, 'SIGKILL')
    return false
  }
  return !isPidAlive(record.pid)
}

export async function reconcileDesktopOrphanedRunProcess(
  runDir: string,
  graceMs = DEFAULT_DESKTOP_TERMINATION_GRACE_MS
): Promise<DesktopOrphanProcessReconcileResult> {
  const record = await readProcessJournal(runDir)
  if (!record) {
    return { kind: 'missing' }
  }
  if (record.stoppedAt) {
    return { kind: 'already-stopped', record }
  }
  const startedMs = Date.parse(record.startedAt)
  const preReboot =
    record.platform !== process.platform ||
    (Number.isFinite(startedMs) && startedMs < Date.now() - uptime() * 1000 - REBOOT_CLOCK_SKEW_MS)
  const stopped = preReboot
    ? true
    : process.platform === 'win32'
      ? await terminateOrphanedWindowsTree(record)
      : await terminateOrphanedPosixTree(record, graceMs)
  if (!stopped) {
    return { kind: 'failed-to-stop', record }
  }
  await writeAtomicJson(
    path.join(runDir, 'result.json'),
    {
      kind: 'fail',
      evidence: 'The execution host restarted and stopped an unfinished task supervisor.'
    },
    false
  ).catch(() => {})
  const updated = (await markDesktopRunProcessJournalStopped(runDir)) ?? {
    ...record,
    stoppedAt: new Date().toISOString()
  }
  return { kind: 'stopped-now', record: updated }
}

export async function reconcileDesktopHostProcessJournalsOnStartup(input: {
  runsDirectory: string
  hostId: string
  activeRunId: string | null
  graceMs?: number
}): Promise<{ stoppedRunIds: string[]; unstoppedRunIds: string[] }> {
  const hostDir = path.join(input.runsDirectory, input.hostId)
  const entries = await readdir(hostDir, { withFileTypes: true }).catch((error: unknown) => {
    if (isFsError(error, 'ENOENT')) {
      return []
    }
    throw error
  })
  const stoppedRunIds: string[] = []
  const unstoppedRunIds: string[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === input.activeRunId) {
      continue
    }
    const outcome = await reconcileDesktopOrphanedRunProcess(
      path.join(hostDir, entry.name),
      input.graceMs
    )
    if (outcome.kind === 'stopped-now') {
      stoppedRunIds.push(outcome.record.runId)
    } else if (outcome.kind === 'failed-to-stop') {
      unstoppedRunIds.push(outcome.record.runId)
    }
  }
  return { stoppedRunIds, unstoppedRunIds }
}
