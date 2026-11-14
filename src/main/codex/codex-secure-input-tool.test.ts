import { describe, expect, it, vi } from 'vitest'
import { agentSessionLeaseFixture } from '../../shared/agent-session-record.test-fixture'
import {
  readNativeChatSecretRequest,
  submitNativeChatSecretRequest
} from '../native-chat/native-chat-secret-requests'
import { liveSecretRequestSession } from '../native-chat/native-chat-secret-session'
import { acquired, fakeCodex, THREAD_ID } from './codex-structured-session-adapter-fixture'
import type { CodexStructuredSessionEvent } from './codex-structured-session-state'

vi.mock('../native-chat/native-chat-secret-session', () => ({
  liveSecretRequestSession: vi.fn()
}))

const sessionId = 'session-1'
const turnId = 'current-turn'
const details = { credentialName: 'deploy.pem', reason: 'Authenticate deployment' }

async function startChat(fence = 7) {
  vi.mocked(liveSecretRequestSession).mockReturnValue(
    agentSessionLeaseFixture({ sessionId, runtimeFence: fence })
  )
  const codex = fakeCodex()
  const events: CodexStructuredSessionEvent[] = []
  const adapter = await acquired(codex, {}, events)
  const connection = codex.connections[0]
  connection.handlers.onNotification?.('turn/started', {
    threadId: THREAD_ID,
    turn: { id: turnId }
  })
  const call = (args: { threadId?: string; arguments?: unknown } = {}) =>
    connection.handlers.onServerRequest?.({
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
  return { adapter, call, connection, events }
}

describe('Codex secure input tool', () => {
  it('waits for the requested upload and returns only status and credential name', async () => {
    const { adapter, call, connection, events } = await startChat()
    try {
      call()
      const request = readNativeChatSecretRequest(sessionId)
      expect(request).toMatchObject(details)
      expect(connection.replies).toHaveLength(0)
      expect(events.some((event) => event.type === 'server-request')).toBe(false)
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
      await adapter.closeSession(sessionId)
    }
  })

  it('rejects foreign threads, stale hosts, and a tool call that includes a value', async () => {
    const { adapter, call, connection, events } = await startChat(8)
    try {
      call()
      vi.mocked(liveSecretRequestSession).mockReturnValue(agentSessionLeaseFixture())
      call({ threadId: 'another-thread' })
      call({ arguments: { ...details, value: 'do-not-journal-this' } })

      expect(readNativeChatSecretRequest(sessionId)).toBeNull()
      expect(connection.replies).toHaveLength(3)
      expect(JSON.stringify(connection.replies)).not.toContain('do-not-journal-this')
      expect(events.some((event) => event.type === 'server-request')).toBe(false)
    } finally {
      await adapter.closeSession(sessionId)
    }
  })

  it('withdraws the form when the provider withdraws the request or ends the turn', async () => {
    const { adapter, call, connection } = await startChat()
    try {
      call()
      expect(readNativeChatSecretRequest(sessionId)).not.toBeNull()
      connection.handlers.onNotification?.('serverRequest/resolved', {
        threadId: THREAD_ID,
        requestId: 17
      })
      await Promise.resolve()
      expect(readNativeChatSecretRequest(sessionId)).toBeNull()
      expect(connection.replies).toHaveLength(0)

      call()
      expect(readNativeChatSecretRequest(sessionId)).not.toBeNull()
      connection.handlers.onNotification?.('turn/completed', {
        threadId: THREAD_ID,
        turn: { id: turnId, status: 'interrupted' }
      })
      await Promise.resolve()
      expect(readNativeChatSecretRequest(sessionId)).toBeNull()
      expect(connection.replies[0]?.result).toMatchObject({ success: false })
    } finally {
      await adapter.closeSession(sessionId)
    }
  })
})
