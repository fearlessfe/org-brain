import { expect, it } from 'vitest'
import type { RuntimeTerminalWait } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import {
  waitForWorkerStartComposer,
  type LaunchedAgentReadinessRuntime
} from './launched-agent-composer-readiness'

const HANDLE = 'term_worker'

function idleWait(blockedReason?: RuntimeTerminalWait['blockedReason']): RuntimeTerminalWait {
  return {
    handle: HANDLE,
    condition: 'tui-idle',
    satisfied: !blockedReason,
    status: 'running',
    exitCode: null,
    ...(blockedReason ? { blockedReason } : {})
  }
}

it('answers a blocked startup screen while the kimi composer marker is still missing', async () => {
  const blocked = idleWait('agent-startup-menu-prompt')
  const runtime: LaunchedAgentReadinessRuntime = {
    waitForTerminal: () => Promise.resolve(blocked),
    // The composer never answers here, so only the blocked screen can settle this start.
    waitForFreshWorkerComposer: () => new Promise<RuntimeTerminalWait>(() => {})
  }
  expect(await waitForWorkerStartComposer(runtime, HANDLE, 'kimi', 10_000)).toBe(blocked)
})

it('keeps waiting through an idle answer and settles on the kimi composer marker', async () => {
  const ready = idleWait()
  const composer = Promise.withResolvers<RuntimeTerminalWait>()
  let idleAnswers = 0
  const runtime: LaunchedAgentReadinessRuntime = {
    // The marker arrives only once a quiet screen has already been read and set aside.
    waitForTerminal: () => {
      idleAnswers += 1
      if (idleAnswers === 2) {
        composer.resolve(ready)
      }
      return Promise.resolve(idleWait())
    },
    waitForFreshWorkerComposer: () => composer.promise
  }
  expect(await waitForWorkerStartComposer(runtime, HANDLE, 'kimi', 10_000)).toBe(ready)
})
