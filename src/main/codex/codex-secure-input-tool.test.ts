import { describe, expect, it, vi } from 'vitest'
import { agentSessionLeaseFixture } from '../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import {
  readNativeChatSecretRequest,
  submitNativeChatSecretRequest
} from '../native-chat/native-chat-secret-requests'
import { liveSecretRequestSession } from '../native-chat/native-chat-secret-session'
import {
  handleCodexSecureInput,
  observeCodexSecureInputResolution,
  cancelCodexSecureInput
} from './codex-secure-input-tool'

const THREAD_ID = 'thread-abc'
vi.mock('../native-chat/native-chat-secret-session', () => ({
  liveSecretRequestSession: vi.fn()
}))

const sessionId = 'session-1'
const turnId = 'current-turn'
const details = { credentialName: 'deploy.pem', reason: 'Authenticate deployment' }

function startChat(hostFence = 7) {
  vi.mocked(liveSecretRequestSession).mockReturnValue(
    agentSessionLeaseFixture({ sessionId, runtimeFence: hostFence })
  )
  const replies: { id: number | string; result: unknown }[] = []
  const connection = {
    closed: false,
    respond: (id: number | string, result: unknown) => {
      replies.push({ id, result })
    },
    replies
  }
  const session = {
    threadId: THREAD_ID,
    ended: false,
    fence: 7,
    activeTurnIds: new Set([turnId]),
    connection
  }
  const call = (args: { threadId?: string; arguments?: unknown } = {}) =>
    handleCodexSecureInput(sessionId, session, {
      id: 17,
      method: 'item/tool/call',
      params: {
        threadId: THREAD_ID,
        turnId,
        callId: 'tool-call',
        namespace: null,
        tool: 'orca_request_secret',
        arguments: details,
        ...args
      }
    })
  return { session, call, connection }
}

describe('Codex secure input tool', () => {
  it('waits for the requested upload and returns only status and credential name', async () => {
    const { session, call, connection } = startChat()
    try {
      expect(call()).toBe(true)
      const request = readNativeChatSecretRequest(sessionId)
      expect(request).toMatchObject(details)
      expect(connection.replies).toHaveLength(0)
      if (!request) {
        throw new Error('Secure request was not published')
      }
      await submitNativeChatSecretRequest(request, details.credentialName, async () => ({
        kind: 'saved',
        path: '/private/chat-secrets/deploy.pem'
      }))
      expect(connection.replies).toEqual([
        {
          id: 17,
          result: {
            contentItems: [
              {
                type: 'inputText',
                text: JSON.stringify({
                  status: 'submitted',
                  credentialName: details.credentialName
                })
              }
            ],
            success: true
          }
        }
      ])
    } finally {
      cancelCodexSecureInput(session)
    }
  })

  it('rejects foreign threads, stale hosts, and a tool call that includes a value', async () => {
    const { session, call, connection } = startChat(8)
    try {
      expect(call()).toBe(true)
      vi.mocked(liveSecretRequestSession).mockReturnValue(agentSessionLeaseFixture())
      call({ threadId: 'another-thread' })
      call({ arguments: { ...details, value: 'do-not-journal-this' } })

      expect(readNativeChatSecretRequest(sessionId)).toBeNull()
      expect(connection.replies).toHaveLength(3)
      expect(JSON.stringify(connection.replies)).not.toContain('do-not-journal-this')
    } finally {
      cancelCodexSecureInput(session)
    }
  })

  it('withdraws the form when the provider withdraws the request or ends the turn', async () => {
    const { session, call, connection } = startChat()
    try {
      expect(call()).toBe(true)
      expect(readNativeChatSecretRequest(sessionId)).not.toBeNull()
      observeCodexSecureInputResolution(session, {
        threadId: THREAD_ID,
        requestId: 17
      })
      await Promise.resolve()
      expect(readNativeChatSecretRequest(sessionId)).toBeNull()
      expect(connection.replies).toHaveLength(0)

      expect(call()).toBe(true)
      expect(readNativeChatSecretRequest(sessionId)).not.toBeNull()
      cancelCodexSecureInput(session, turnId)
      await Promise.resolve()
      expect(readNativeChatSecretRequest(sessionId)).toBeNull()
      expect(connection.replies[0]?.result).toMatchObject({ success: false })
    } finally {
      cancelCodexSecureInput(session)
    }
  })
})
