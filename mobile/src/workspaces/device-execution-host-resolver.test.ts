import { describe, expect, it, vi } from 'vitest'
import {
  ProjectIdSchema,
  type ProjectAssistantBridge
} from '@orca-cloud/project-assistant-contract'
import type { Translate } from '../i18n/mobile-i18n'
import type { UnvalidatedRpcRequestPort } from '../transport/rpc/unvalidated-rpc-request-port'
import {
  WorkspaceDeviceAccountError,
  resolveDeviceExecutionHosts
} from './device-execution-host-resolver'

const PROJECT_ID = ProjectIdSchema.parse('11111111-1111-4111-8111-111111111111')
const DESKTOP_HOST_ID = '22222222-2222-4222-8222-222222222222'
const OTHER_HOST_ID = '33333333-3333-4333-8333-333333333333'
const API_ORIGIN = 'https://assistant.example.test'

const t: Translate = (_key, fallback) => fallback

function createBridgeStub(
  listExecutionHosts: ProjectAssistantBridge['listExecutionHosts']
): ProjectAssistantBridge {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial ProjectAssistantBridge test double implements only listExecutionHosts used by resolveDeviceExecutionHosts
  return { listExecutionHosts } as never
}

function mockHost(id: string, label: string) {
  return {
    id,
    label,
    lastSeen: '2026-12-08T00:00:00.000Z',
    capabilities: {
      agents: ['codex' as const],
      checkedAt: '2026-12-08T00:00:00.000Z'
    }
  }
}

describe('resolveDeviceExecutionHosts', () => {
  it('blocks execution when paired desktop is signed out and does not fall back', async () => {
    const sendRequest = vi.fn<UnvalidatedRpcRequestPort['sendRequest']>(async () => ({
      id: '1',
      ok: true,
      result: { status: 'desktop-signed-out' }
    }))
    const listExecutionHosts = vi.fn<ProjectAssistantBridge['listExecutionHosts']>()
    const client: UnvalidatedRpcRequestPort = { sendRequest }
    const bridge = createBridgeStub(listExecutionHosts)

    await expect(
      resolveDeviceExecutionHosts({
        client,
        bridge,
        projectId: PROJECT_ID,
        expectedSubject: 'user-a',
        apiOrigin: API_ORIGIN,
        t
      })
    ).rejects.toMatchObject({
      name: 'WorkspaceDeviceAccountError',
      code: 'desktop-signed-out'
    })
    expect(sendRequest).toHaveBeenCalledTimes(1)
    expect(sendRequest).toHaveBeenCalledWith(
      'pairing.workspaceExecutionHost',
      { apiOrigin: API_ORIGIN, projectId: PROJECT_ID, expectedSubject: 'user-a' },
      { failWhenDisconnected: true }
    )
    expect(listExecutionHosts).not.toHaveBeenCalled()
  })

  it('strictly blocks execution on account subject mismatch without falling back', async () => {
    const sendRequest = vi.fn<UnvalidatedRpcRequestPort['sendRequest']>(async () => ({
      id: '1',
      ok: true,
      result: { status: 'subject-mismatch' }
    }))
    const listExecutionHosts = vi.fn<ProjectAssistantBridge['listExecutionHosts']>()
    const client: UnvalidatedRpcRequestPort = { sendRequest }
    const bridge = createBridgeStub(listExecutionHosts)

    await expect(
      resolveDeviceExecutionHosts({
        client,
        bridge,
        projectId: PROJECT_ID,
        expectedSubject: 'user-a',
        apiOrigin: API_ORIGIN,
        t
      })
    ).rejects.toBeInstanceOf(WorkspaceDeviceAccountError)
    expect(sendRequest).toHaveBeenCalledTimes(1)
    expect(listExecutionHosts).not.toHaveBeenCalled()
  })

  it('returns only the matched desktop built-in host and falls back cleanly on old cloud servers', async () => {
    const sendRequest = vi.fn<UnvalidatedRpcRequestPort['sendRequest']>(async () => ({
      id: '1',
      ok: true,
      result: {
        status: 'ready',
        hostId: DESKTOP_HOST_ID,
        capabilities: {
          hostKind: 'desktop',
          dispatchProtocolV2: true,
          agents: ['codex'],
          readyRepositoryIds: []
        },
        readyRepositoryIds: []
      }
    }))
    const listExecutionHosts = vi
      .fn<ProjectAssistantBridge['listExecutionHosts']>()
      .mockResolvedValueOnce({
        kind: 'error',
        error: {
          code: 'invalid-input',
          message: 'Unknown includeProtocolCapabilities',
          retryable: false
        }
      })
      .mockResolvedValueOnce({
        kind: 'ok',
        value: {
          hosts: [mockHost(OTHER_HOST_ID, 'Legacy CLI'), mockHost(DESKTOP_HOST_ID, 'MacBook')]
        }
      })
    const client: UnvalidatedRpcRequestPort = { sendRequest }
    const bridge = createBridgeStub(listExecutionHosts)

    const hosts = await resolveDeviceExecutionHosts({
      client,
      bridge,
      projectId: PROJECT_ID,
      expectedSubject: 'user-a',
      apiOrigin: API_ORIGIN,
      t
    })
    expect(hosts).toEqual([mockHost(DESKTOP_HOST_ID, 'MacBook')])
    expect(listExecutionHosts).toHaveBeenNthCalledWith(1, {
      projectId: PROJECT_ID,
      includeCapabilities: true,
      includeRework: true,
      includeProtocolCapabilities: true
    })
    expect(listExecutionHosts).toHaveBeenNthCalledWith(2, {
      projectId: PROJECT_ID,
      includeCapabilities: true,
      includeRework: true
    })
  })

  it('fails closed without calling pairing.projectWorkerIds when desktop is older, unavailable, or missing apiOrigin', async () => {
    const listExecutionHosts = vi.fn<ProjectAssistantBridge['listExecutionHosts']>()
    const bridge = createBridgeStub(listExecutionHosts)

    const oldDesktopSendRequest = vi
      .fn<UnvalidatedRpcRequestPort['sendRequest']>()
      .mockResolvedValueOnce({
        id: '1',
        ok: false,
        error: { code: 'method_not_found', message: 'Method not found' }
      })
    const oldDesktopClient: UnvalidatedRpcRequestPort = {
      sendRequest: oldDesktopSendRequest
    }

    await expect(
      resolveDeviceExecutionHosts({
        client: oldDesktopClient,
        bridge,
        projectId: PROJECT_ID,
        expectedSubject: 'user-a',
        apiOrigin: API_ORIGIN,
        t
      })
    ).rejects.toThrow('Update Orca on this computer to run its workspace agents.')
    expect(oldDesktopSendRequest).toHaveBeenCalledTimes(1)
    expect(oldDesktopSendRequest).toHaveBeenCalledWith(
      'pairing.workspaceExecutionHost',
      { apiOrigin: API_ORIGIN, projectId: PROJECT_ID, expectedSubject: 'user-a' },
      { failWhenDisconnected: true }
    )

    const unavailableSendRequest = vi
      .fn<UnvalidatedRpcRequestPort['sendRequest']>()
      .mockResolvedValueOnce({
        id: '2',
        ok: true,
        result: { status: 'unavailable', reason: 'not configured' }
      })
    const unavailableClient: UnvalidatedRpcRequestPort = {
      sendRequest: unavailableSendRequest
    }

    await expect(
      resolveDeviceExecutionHosts({
        client: unavailableClient,
        bridge,
        projectId: PROJECT_ID,
        expectedSubject: 'user-a',
        apiOrigin: API_ORIGIN,
        t
      })
    ).resolves.toEqual([])
    expect(unavailableSendRequest).toHaveBeenCalledTimes(1)

    const missingOriginSendRequest = vi.fn<UnvalidatedRpcRequestPort['sendRequest']>()
    await expect(
      resolveDeviceExecutionHosts({
        client: { sendRequest: missingOriginSendRequest },
        bridge,
        projectId: PROJECT_ID,
        expectedSubject: 'user-a',
        t
      })
    ).rejects.toThrow('This workspace service cannot run a local agent on the selected computer.')
    expect(missingOriginSendRequest).not.toHaveBeenCalled()
    expect(listExecutionHosts).not.toHaveBeenCalled()
  })
})
