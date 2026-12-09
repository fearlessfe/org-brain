import type { ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import {
  childProcessHasExited,
  forceTerminateProcessTree,
  posixProcessGroupQuiet,
  processGroupExists,
  signalProcessTree
} from '@orca/process-host/process-tree-termination'

export const DEFAULT_TERMINATION_GRACE_MS = 500
const QUIESCENCE_POLL_MS = 25

function killRootHandle(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    child.kill(signal)
  } catch {
    /* already gone */
  }
}

async function waitForChildExit(child: ChildProcess, timeoutMs: number): Promise<void> {
  if (childProcessHasExited(child) || timeoutMs <= 0) {
    return
  }
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  timer.unref?.()
  try {
    await once(child, 'exit', { signal: ac.signal })
  } catch {
    // Either grace elapsed or child emitted an error/abort; caller inspects exit state next.
  } finally {
    clearTimeout(timer)
  }
}

/** Terminates a child process tree gracefully (`SIGTERM`), escalating to `SIGKILL` after grace. */
export async function terminateChildProcessTree(
  child: ChildProcess,
  graceMs = DEFAULT_TERMINATION_GRACE_MS
): Promise<boolean> {
  if (!child.pid) {
    killRootHandle(child, 'SIGTERM')
    return true
  }
  if (process.platform === 'win32') {
    if (childProcessHasExited(child)) {
      return true
    }
    const signaled = await signalProcessTree(child, 'SIGTERM')
    if (!childProcessHasExited(child)) {
      return await forceTerminateProcessTree(child)
    }
    return signaled
  }

  const pid = child.pid
  const hasGroup = processGroupExists(pid)
  if (hasGroup) {
    await signalProcessTree(child, 'SIGTERM')
  } else if (!childProcessHasExited(child)) {
    killRootHandle(child, 'SIGTERM')
  }

  const deadline = Date.now() + Math.max(0, graceMs)
  await waitForChildExit(child, Math.max(0, deadline - Date.now()))
  if (hasGroup) {
    while (Date.now() < deadline && !(await posixProcessGroupQuiet(pid))) {
      await delay(Math.min(QUIESCENCE_POLL_MS, Math.max(1, deadline - Date.now())))
    }
  }

  if (childProcessHasExited(child) && (!hasGroup || (await posixProcessGroupQuiet(pid)))) {
    return true
  }

  if (hasGroup || processGroupExists(pid)) {
    const killed = await forceTerminateProcessTree(child)
    if (!childProcessHasExited(child)) {
      killRootHandle(child, 'SIGKILL')
      await waitForChildExit(child, DEFAULT_TERMINATION_GRACE_MS)
    }
    return killed
  }

  if (!childProcessHasExited(child)) {
    killRootHandle(child, 'SIGKILL')
    await waitForChildExit(child, DEFAULT_TERMINATION_GRACE_MS)
  }
  return childProcessHasExited(child)
}
