import type { ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import {
  forceTerminateProcessTree,
  posixProcessGroupQuiet
} from '@orca/process-host/process-tree-termination'

export const DEFAULT_DESKTOP_TERMINATION_GRACE_MS = 500
const QUIESCENCE_POLL_MS = 25

function childExited(child: Pick<ChildProcess, 'exitCode' | 'signalCode'>): boolean {
  return (child.exitCode ?? null) !== null || (child.signalCode ?? null) !== null
}

function posixGroupExists(pid: number): boolean {
  try {
    process.kill(-pid, 0)
    return true
  } catch (error) {
    return !(
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'ESRCH'
    )
  }
}

function killRootHandle(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    child.kill(signal)
  } catch {
    /* already gone */
  }
}

async function waitForChildExit(child: ChildProcess, timeoutMs: number): Promise<void> {
  if (childExited(child) || timeoutMs <= 0) {
    return
  }
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  timer.unref?.()
  try {
    await once(child, 'exit', { signal: ac.signal })
  } catch {
    // Grace elapsed or child errored; caller inspects exit state next.
  } finally {
    clearTimeout(timer)
  }
}

/** Terminates a child process tree gracefully (`SIGTERM`), escalating to `SIGKILL` after grace. */
export async function terminateDesktopChildTree(
  child: ChildProcess,
  graceMs = DEFAULT_DESKTOP_TERMINATION_GRACE_MS
): Promise<boolean> {
  if (!child.pid) {
    killRootHandle(child, 'SIGTERM')
    return true
  }
  if (process.platform === 'win32') {
    return childExited(child) ? true : await forceTerminateProcessTree(child)
  }

  const pid = child.pid
  const hasGroup = posixGroupExists(pid)
  if (hasGroup) {
    try {
      process.kill(-pid, 'SIGTERM')
    } catch {
      /* group exited */
    }
  } else if (!childExited(child)) {
    killRootHandle(child, 'SIGTERM')
  }

  const deadline = Date.now() + Math.max(0, graceMs)
  await waitForChildExit(child, Math.max(0, deadline - Date.now()))
  if (hasGroup) {
    while (Date.now() < deadline && !(await posixProcessGroupQuiet(pid))) {
      await delay(Math.min(QUIESCENCE_POLL_MS, Math.max(1, deadline - Date.now())))
    }
  }

  if (childExited(child) && (!hasGroup || (await posixProcessGroupQuiet(pid)))) {
    return true
  }

  if (hasGroup || posixGroupExists(pid)) {
    const killed = await forceTerminateProcessTree(child)
    if (!childExited(child)) {
      killRootHandle(child, 'SIGKILL')
      await waitForChildExit(child, DEFAULT_DESKTOP_TERMINATION_GRACE_MS)
    }
    return killed
  }

  if (!childExited(child)) {
    killRootHandle(child, 'SIGKILL')
    await waitForChildExit(child, DEFAULT_DESKTOP_TERMINATION_GRACE_MS)
  }
  return childExited(child)
}
