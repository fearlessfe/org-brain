import { describe, expect, it, vi } from 'vitest'
import { CodexAppServerRequestError } from './app-server/codex-app-server-request-error'
import type { CodexAppServerConnection } from './app-server/codex-app-server-connection-types'
import { openCodexThread } from './structured/threads/codex-structured-thread-open'

describe('Codex credential tools', () => {
  it('opens an ordinary thread when older Codex explicitly refuses the tool parameter', async () => {
    const request = vi
      .fn<CodexAppServerConnection['request']>()
      .mockRejectedValueOnce(
        new CodexAppServerRequestError('thread/start', -32602, 'unknown field `dynamicTools`')
      )
      .mockResolvedValueOnce({ thread: { id: 'thread-legacy' } })

    await expect(
      openCodexThread({ request }, { cwd: '/workspace', resumeThreadId: null }, 2_000)
    ).resolves.toMatchObject({ threadId: 'thread-legacy' })
    expect(request).toHaveBeenLastCalledWith(
      'thread/start',
      { cwd: '/workspace', threadSource: 'user' },
      { timeoutMs: 2_000 }
    )
  })
})
