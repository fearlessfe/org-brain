import { uptime } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { runProcess } from '@orca/process-host'
import { admitProcessTreeKill } from '@orca/process-host/process-tree-kill-gate'
import {
  posixProcessGroupQuiet,
  processGroupExists
} from '@orca/process-host/process-tree-termination'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { WINDOWS_TASKKILL_WAIT_MS } from '@orca/process-host/windows-tree-kill'
import { readWindowsProcessCreationTime } from '../main/windows/windows-process-table'

const REBOOT_CLOCK_SKEW_MS = 5_000
// A reused pid is far younger than the record; a real child may only trail or lead it by stamp jitter.
const PID_IDENTITY_YOUNGER_SLACK_S = 3
const PID_IDENTITY_OLDER_SLACK_S = 3
const PROBE_TIMEOUT_MS = 2_000

export function isCliPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM'
  }
}

export function isCliProcessGroupAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) {
    return false
  }
  if (isCliPidAlive(pid)) {
    return true
  }
  return process.platform !== 'win32' && processGroupExists(pid)
}

let cachedSelfPgid: Promise<number | null> | undefined

function readSelfPosixPgid(): Promise<number | null> {
  if (process.platform === 'win32') {
    return Promise.resolve(null)
  }
  cachedSelfPgid ??= runProcess({
    program: 'ps',
    args: ['-o', 'pgid=', '-p', String(process.pid)],
    timeoutMs: PROBE_TIMEOUT_MS
  })
    .then((res) => {
      const parsed = Number.parseInt(res.stdout.trim(), 10)
      return res.code === 0 && Number.isInteger(parsed) && parsed > 0 ? parsed : null
    })
    .catch(() => null)
  return cachedSelfPgid
}

// etime is the one start-age keyword shared by macOS and procps-ng; format [[dd-]hh:]mm:ss.
function readPosixEtimeAgeS(output: string): number | null {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(output.trim())
  if (!match) {
    return null
  }
  const days = Number(match[1] ?? 0)
  const hours = Number(match[2] ?? 0)
  const minutes = Number(match[3])
  const seconds = Number(match[4])
  return ((days * 24 + hours) * 60 + minutes) * 60 + seconds
}

// A reused pid started long after the recorded spawn; only a matching ps start age proves it is ours.
async function livePidMatchesRecordedStart(pid: number, startedMs: number): Promise<boolean> {
  const probe = await runProcess({
    program: 'ps',
    args: ['-o', 'etime=', '-p', String(pid)],
    timeoutMs: PROBE_TIMEOUT_MS
  }).catch(() => null)
  if (!probe || probe.code !== 0) {
    return false
  }
  const liveAgeS = readPosixEtimeAgeS(probe.stdout)
  if (liveAgeS === null) {
    return false
  }
  const recordedAgeS = Math.floor((Date.now() - startedMs) / 1000)
  return (
    liveAgeS >= recordedAgeS - PID_IDENTITY_YOUNGER_SLACK_S &&
    liveAgeS <= recordedAgeS + PID_IDENTITY_OLDER_SLACK_S
  )
}

export function captureCliPidCreationTime(pid: number | undefined): number | null {
  return process.platform === 'win32' && pid !== undefined
    ? readWindowsProcessCreationTime(pid)
    : null
}

async function terminateOrphanCliWindowsTree(
  pid: number,
  expectedCreationTimeMs: number | null
): Promise<boolean> {
  if (expectedCreationTimeMs === null) {
    return false
  }
  const recordedCreationTimeMs = readWindowsProcessCreationTime(pid)
  if (recordedCreationTimeMs === null) {
    return false
  }
  if (recordedCreationTimeMs !== expectedCreationTimeMs) {
    return true
  }
  if (!admitProcessTreeKill({ pid, site: 'run-process-tree', scope: 'win-taskkill-tree' })) {
    return false
  }
  const killed = await runProcess({
    program: windowsSystem32Binary('taskkill.exe'),
    args: ['/pid', String(pid), '/t', '/f'],
    timeoutMs: WINDOWS_TASKKILL_WAIT_MS
  }).catch(() => null)
  if (!isCliPidAlive(pid)) {
    return true
  }
  if (killed?.code !== 0) {
    return false
  }
  const liveCreationTimeMs = readWindowsProcessCreationTime(pid)
  return liveCreationTimeMs !== null && liveCreationTimeMs !== expectedCreationTimeMs
}

async function terminateOrphanCliPosixTree(
  pid: number,
  startedMs: number,
  graceMs: number
): Promise<boolean> {
  if (!(await livePidMatchesRecordedStart(pid, startedMs))) {
    return true
  }
  const selfPgid = await readSelfPosixPgid()
  if (selfPgid !== null && pid === selfPgid) {
    return true
  }
  const hasGroup = processGroupExists(pid)
  try {
    process.kill(hasGroup ? -pid : pid, 'SIGTERM')
  } catch {
    /* already gone */
  }
  const deadline = Date.now() + Math.max(0, graceMs)
  while (Date.now() < deadline) {
    if (await posixProcessGroupQuiet(pid)) {
      return true
    }
    await delay(Math.min(40, Math.max(1, deadline - Date.now())))
  }
  if (processGroupExists(pid)) {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      /* already gone */
    }
  }
  if (isCliPidAlive(pid)) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      /* already gone */
    }
  }
  return posixProcessGroupQuiet(pid)
}

// false when a live process may still be ours; Windows requires an exact creation-time match before signaling.
export async function terminateOrphanCliPid(
  identity: { pid: number; startedAt?: string | null; createdAtMs?: number | null },
  graceMs: number
): Promise<boolean> {
  const { pid } = identity
  const startedMs = Date.parse(identity.startedAt ?? '')
  if (
    !Number.isInteger(pid) ||
    pid <= 1 ||
    pid === process.pid ||
    pid === process.ppid ||
    (Number.isFinite(startedMs) && startedMs < Date.now() - uptime() * 1000 - REBOOT_CLOCK_SKEW_MS)
  ) {
    return true
  }
  if (!isCliPidAlive(pid)) {
    return true
  }
  if (process.platform === 'win32') {
    return terminateOrphanCliWindowsTree(pid, identity.createdAtMs ?? null)
  }
  return Number.isFinite(startedMs) ? terminateOrphanCliPosixTree(pid, startedMs, graceMs) : true
}
