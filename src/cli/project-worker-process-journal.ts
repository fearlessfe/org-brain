import { randomUUID } from 'node:crypto'
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { uptime } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { runProcess } from '@orca/process-host'
import { admitProcessTreeKill } from '@orca/process-host/process-tree-kill-gate'
import {
  posixProcessGroupQuiet,
  processGroupExists
} from '@orca/process-host/process-tree-termination'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { WINDOWS_TASKKILL_WAIT_MS } from '@orca/process-host/windows-tree-kill'
import { z } from 'zod'
import { lazyZodSchema } from '../shared/schema/lazy-zod-schema'
import { fsError, readJournal, writeJournal } from './project-worker-journal'
import { DEFAULT_TERMINATION_GRACE_MS } from './project-worker-process'

const QUIESCENCE_POLL_MS = 25
const FORCE_KILL_WAIT_MS = 2_000
const REBOOT_CLOCK_SKEW_MS = 5_000
const PROCESS_JOURNAL_FILE = 'process.json'

export const RunProcessJournalSchema = lazyZodSchema(() =>
  z
    .object({
      runId: z.string().uuid(),
      hostId: z.string().min(1).max(256),
      pid: z.number().int().positive(),
      pgid: z.number().int().positive().nullable(),
      platform: z.string().min(1).max(64),
      startedAt: z.string().min(1).max(64),
      stoppedAt: z.string().min(1).max(64).optional()
    })
    .strict()
)

export type RunProcessJournalRecord = z.infer<typeof RunProcessJournalSchema>

export type OrphanProcessReconcileResult =
  | { kind: 'missing' }
  | { kind: 'already-stopped'; record: RunProcessJournalRecord }
  | { kind: 'stopped-now'; record: RunProcessJournalRecord }
  | { kind: 'failed-to-stop'; record: RunProcessJournalRecord }

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !fsError(error, 'ESRCH')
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

export function writeRunProcessJournalSync(
  journalDir: string,
  input: { runId: string; hostId: string; pid: number }
): void {
  if (!Number.isInteger(input.pid) || input.pid <= 1) {
    return
  }
  const record: RunProcessJournalRecord = {
    runId: input.runId,
    hostId: input.hostId,
    pid: input.pid,
    pgid: process.platform === 'win32' ? null : input.pid,
    platform: process.platform,
    startedAt: new Date().toISOString()
  }
  mkdirSync(journalDir, { mode: 0o700, recursive: true })
  const target = join(journalDir, PROCESS_JOURNAL_FILE)
  const temp = `${target}.${randomUUID()}`
  try {
    writeFileSync(temp, JSON.stringify(record), { mode: 0o600, flag: 'wx' })
    renameSync(temp, target)
  } finally {
    rmSync(temp, { force: true })
  }
}

export async function markRunProcessJournalStopped(
  journalDir: string
): Promise<RunProcessJournalRecord | null> {
  const file = join(journalDir, PROCESS_JOURNAL_FILE)
  const existing = await readJournal(file, RunProcessJournalSchema).catch(() => null)
  if (!existing) {
    return null
  }
  if (existing.stoppedAt) {
    return existing
  }
  const updated: RunProcessJournalRecord = {
    ...existing,
    stoppedAt: new Date().toISOString()
  }
  await writeJournal(file, updated, true).catch(() => false)
  return updated
}

async function terminateOrphanedPosixTree(
  record: RunProcessJournalRecord,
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
  const hasGroup = processGroupExists(pgid)
  if (!hasGroup && !isPidAlive(record.pid)) {
    return true
  }
  if (hasGroup) {
    try {
      process.kill(-pgid, 'SIGTERM')
    } catch {
      /* group already gone */
    }
  } else {
    try {
      process.kill(record.pid, 'SIGTERM')
    } catch {
      /* process already gone */
    }
  }
  const graceDeadline = Date.now() + Math.max(0, graceMs)
  while (Date.now() < graceDeadline) {
    if (await posixProcessGroupQuiet(pgid)) {
      return true
    }
    await delay(Math.min(QUIESCENCE_POLL_MS, Math.max(1, graceDeadline - Date.now())))
  }
  if (await posixProcessGroupQuiet(pgid)) {
    return true
  }
  if (processGroupExists(pgid)) {
    try {
      process.kill(-pgid, 'SIGKILL')
    } catch {
      /* group already gone */
    }
  }
  if (isPidAlive(record.pid)) {
    try {
      process.kill(record.pid, 'SIGKILL')
    } catch {
      /* process already gone */
    }
  }
  const killDeadline = Date.now() + FORCE_KILL_WAIT_MS
  while (Date.now() < killDeadline) {
    if (await posixProcessGroupQuiet(pgid)) {
      return true
    }
    await delay(QUIESCENCE_POLL_MS)
  }
  return await posixProcessGroupQuiet(pgid)
}

async function terminateOrphanedWindowsTree(record: RunProcessJournalRecord): Promise<boolean> {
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
    try {
      process.kill(record.pid, 'SIGKILL')
    } catch {
      /* already gone */
    }
    return false
  }
  const killed = await runProcess({
    program: windowsSystem32Binary('taskkill.exe'),
    args: ['/pid', String(record.pid), '/t', '/f'],
    timeoutMs: WINDOWS_TASKKILL_WAIT_MS
  }).catch(() => null)
  if (killed?.code !== 0) {
    try {
      process.kill(record.pid, 'SIGKILL')
    } catch {
      /* already gone */
    }
    return false
  }
  return !isPidAlive(record.pid)
}

export async function reconcileOrphanedRunProcess(
  runDir: string,
  graceMs = DEFAULT_TERMINATION_GRACE_MS
): Promise<OrphanProcessReconcileResult> {
  const file = join(runDir, PROCESS_JOURNAL_FILE)
  const record = await readJournal(file, RunProcessJournalSchema).catch(() => null)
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
  await writeJournal(
    join(runDir, 'result.json'),
    {
      kind: 'fail',
      evidence: 'The execution host restarted and stopped an unfinished task supervisor.'
    },
    false
  ).catch(() => false)
  const updated = (await markRunProcessJournalStopped(runDir)) ?? {
    ...record,
    stoppedAt: new Date().toISOString()
  }
  return { kind: 'stopped-now', record: updated }
}

export async function reconcileHostProcessJournalsOnStartup(input: {
  root: string
  hostId: string
  activeRunIds: ReadonlySet<string>
  graceMs?: number
}): Promise<{ stoppedRunIds: string[]; unstoppedRunIds: string[] }> {
  const hostDir = join(input.root, input.hostId)
  const entries = await readdir(hostDir, { withFileTypes: true }).catch((error: unknown) => {
    if (fsError(error, 'ENOENT')) {
      return []
    }
    throw error
  })
  const stoppedRunIds: string[] = []
  const unstoppedRunIds: string[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || input.activeRunIds.has(entry.name)) {
      continue
    }
    const outcome = await reconcileOrphanedRunProcess(join(hostDir, entry.name), input.graceMs)
    if (outcome.kind === 'stopped-now') {
      stoppedRunIds.push(outcome.record.runId)
    } else if (outcome.kind === 'failed-to-stop') {
      unstoppedRunIds.push(outcome.record.runId)
    }
  }
  return { stoppedRunIds, unstoppedRunIds }
}
