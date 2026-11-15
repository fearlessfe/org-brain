// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import {
  CloudSecretRequestSchema,
  ConversationSchema,
  type CloudSecretReceipt,
  type Result
} from '@orca-cloud/project-assistant-contract'
import {
  createAssistantFixture,
  conversation,
  deferred,
  ok,
  project,
  turn
} from './assistant.test-fixture'
import { createProjectAssistantStore, type ProjectAssistantStore } from './project-assistant-store'

let store: ProjectAssistantStore | undefined
afterEach(() => {
  store?.dispose()
  localStorage.clear()
  vi.restoreAllMocks()
})

it.each([
  { capable: true, cloud: true, mode: 'chat', enabled: true },
  { capable: false, cloud: true, mode: 'chat', enabled: false },
  { capable: true, cloud: false, mode: 'chat', enabled: false },
  { capable: true, cloud: true, mode: 'new-plan', enabled: false }
])(
  'opts into secret interactions only for a capable cloud chat ($capable/$cloud/$mode)',
  async ({ capable, cloud, mode, enabled }) => {
    const { bridge } = createAssistantFixture()
    vi.spyOn(bridge, 'getSecretCapability').mockResolvedValue(
      capable
        ? ok({
            protocol: 'orca-cloud-secrets-v1',
            input: true,
            use: true,
            serverName: 'Cloud service'
          })
        : {
            kind: 'error',
            error: { code: 'unsupported-capability', message: 'Unavailable', retryable: false }
          }
    )
    vi.spyOn(bridge, 'listConversations').mockResolvedValue(
      ok({
        items: [
          ConversationSchema.parse({
            ...conversation,
            resourceId: cloud
              ? `project-assistant:workspace-agent:${project.id}`
              : conversation.resourceId
          })
        ],
        nextCursor: null
      })
    )
    const submit = vi.spyOn(bridge, 'submitTurn')
    store = createProjectAssistantStore(bridge)
    await store.start()
    await vi.waitFor(() => {
      expect(store?.getState().secretCapability?.kind).toBe(capable ? 'ready' : 'error')
      expect(store?.getState().conversationId).toBe(conversation.id)
    })
    await store.submit({
      conversationId: conversation.id,
      requestId: '61000000-0000-4000-8000-000000000001',
      text: 'Configure the integration',
      mode: mode === 'chat' ? { kind: 'chat' } : { kind: 'new-plan', title: 'Plan' }
    })
    const input = submit.mock.calls[0]?.[0]
    expect(input?.secretInteractions).toBe(enabled ? 1 : undefined)
    expect(input && Object.hasOwn(input, 'secretInteractions')).toBe(enabled)
  }
)

it('keeps submitted values out of store state and fences the receipt on account replacement', async () => {
  const fixture = createAssistantFixture()
  const pending = deferred<Result<CloudSecretReceipt>>()
  const submit = vi.spyOn(fixture.bridge, 'submitSecret').mockReturnValue(pending.promise)
  store = createProjectAssistantStore(fixture.bridge)
  await store.start()
  await vi.waitFor(() => expect(store?.getState().conversationId).toBe(conversation.id))
  await store.submit({
    conversationId: conversation.id,
    requestId: '61000000-0000-4000-8000-000000000002',
    text: 'Configure the integration',
    mode: { kind: 'chat' }
  })
  const request = CloudSecretRequestSchema.parse({
    id: '91000000-0000-4000-8000-000000000001',
    kind: 'upload',
    turnId: turn.id,
    attemptId: turn.attempt.id,
    credentialName: 'integration-key',
    reason: 'Authenticate',
    expiresAt: '2099-01-01T00:00:00Z',
    serverName: 'Cloud service'
  })
  const result = store.secrets.submit(request, 'synthetic-private-value')
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    id: request.id,
    turnId: request.turnId,
    expectedAttemptId: request.attemptId,
    value: 'synthetic-private-value'
  })
  expect(JSON.stringify(store.getState())).not.toContain('synthetic-private-value')
  fixture.emitSession({ kind: 'signed-out' })
  pending.resolve(ok({ status: 'submitted', credentialName: request.credentialName }))
  expect(await result).toMatchObject({ kind: 'error', error: { code: 'cancelled' } })
  expect(JSON.stringify(store.getState())).not.toContain('synthetic-private-value')
})
