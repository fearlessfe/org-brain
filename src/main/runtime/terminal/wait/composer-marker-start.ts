import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeTerminalWait } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { waitForLaunchTuiIdle } from './antigravity-announcement-dismiss'

type ComposerStartRuntime = Pick<
  OrcaRuntimeService,
  'waitForTerminal' | 'waitForFreshWorkerComposer'
>

/** A composer marker settles the start; only a startup screen a person must answer may settle it first. */
function firstComposerAnswer(
  composer: Promise<RuntimeTerminalWait>,
  blocked: Promise<RuntimeTerminalWait | null>
): Promise<RuntimeTerminalWait> {
  return new Promise((resolve, reject) => {
    let settled = false
    composer.then(
      (wait) => {
        if (!settled) {
          settled = true
          resolve(wait)
        }
      },
      (error: unknown) => {
        if (!settled) {
          settled = true
          reject(error)
        }
      }
    )
    void blocked.then((wait) => {
      if (!settled && wait) {
        settled = true
        resolve(wait)
      }
    })
  })
}

// A quiet boot reads as idle too, so the idle probe is read again until it reports a screen a person must answer.
const BLOCKED_SCREEN_POLL_MS = 250

async function waitForBlockedLaunchScreen(
  runtime: ComposerStartRuntime,
  handle: string,
  agent: TuiAgent,
  timeoutMs: number,
  signal: AbortSignal
): Promise<RuntimeTerminalWait | null> {
  const deadline = Date.now() + timeoutMs
  while (!signal.aborted) {
    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) {
      return null
    }
    const wait = await waitForLaunchTuiIdle(runtime, handle, agent, remainingMs, signal).catch(
      () => null
    )
    if (wait && !wait.satisfied && wait.blockedReason) {
      return wait
    }
    await new Promise((resolve) => setTimeout(resolve, BLOCKED_SCREEN_POLL_MS))
  }
  return null
}

/** Wait for a freshly launched agent's own composer marker, never a quiet screen. */
export async function waitForComposerMarkerStart(
  runtime: ComposerStartRuntime,
  handle: string,
  agent: TuiAgent,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<RuntimeTerminalWait> {
  if (agent !== 'kimi') {
    return runtime.waitForFreshWorkerComposer(handle, agent, timeoutMs, signal && { signal })
  }
  // Kimi's startup menus are not all pre-trusted away, and no composer marker fires on one.
  const stop = new AbortController()
  const lanes = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal
  try {
    return await firstComposerAnswer(
      runtime.waitForFreshWorkerComposer(handle, agent, timeoutMs, { signal: lanes }),
      waitForBlockedLaunchScreen(runtime, handle, agent, timeoutMs, lanes)
    )
  } finally {
    stop.abort()
  }
}
