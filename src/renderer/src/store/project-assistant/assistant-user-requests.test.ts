// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createProjectAssistantStore, type ProjectAssistantStore } from './project-assistant-store'
import { createAssistantFixture, project, conversation, ok } from './assistant.test-fixture'

let store: ProjectAssistantStore | undefined
afterEach(() => {
  store?.dispose()
  vi.restoreAllMocks()
})
it('opts a regular chat into questions without enabling credentials and keeps old servers compatible', async () => {
  const { bridge } = createAssistantFixture()
  const capability = vi.spyOn(bridge, 'getUserRequestCapability').mockResolvedValue(
    ok({
      protocol: 'orca-user-requests-v1',
      questions: true,
      credentials: false,
      credentialUse: false,
      serverName: 'Test server'
    })
  )
  const submit = vi.spyOn(bridge, 'submitTurn')
  store = createProjectAssistantStore(bridge)
  await store.start()
  await store.selectProject(project.id)
  await store.selectConversation(conversation.id)
  await store.submit({
    conversationId: conversation.id,
    requestId: '60000000-0000-4000-8000-000000000001',
    text: 'Ask a question',
    mode: { kind: 'chat' }
  })
  expect(submit).toHaveBeenLastCalledWith(expect.objectContaining({ userInteractions: 1 }))
  expect(submit.mock.lastCall?.[0]).not.toHaveProperty('secretInteractions')
  capability.mockResolvedValue({
    kind: 'error',
    error: { code: 'not-found', message: 'Old server', retryable: false }
  })
  await store.userRequests.probe()
  expect(store.getState().userRequestCapability?.kind).toBe('error')
})
