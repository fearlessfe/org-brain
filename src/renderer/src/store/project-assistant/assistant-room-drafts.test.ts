import { expect, it } from 'vitest'
import { createProjectAssistantStore } from './project-assistant-store'
import {
  conversation,
  createAssistantFixture,
  otherProject,
  project
} from './assistant.test-fixture'

it('restores the task only in its original room and forgets it permanently when access is revoked', async () => {
  const fixture = createAssistantFixture()
  const store = createProjectAssistantStore(fixture.bridge)
  try {
    await store.start()
    await store.selectProject(project.id)
    await store.selectConversation(conversation.id)
    const original = store.getState()
    store.drafts.edit(original, {
      text: 'Inspect the changes',
      picked: { agent: 'codex', hostId: 'desktop' },
      target: { hostId: 'desktop', destination: { kind: 'project-folder' } }
    })
    await store.selectProject(otherProject.id)
    store.drafts.edit(original, { text: 'Late edit' })
    expect(store.drafts.read(store.getState()).text).toBe('')
    await store.selectProject(project.id)
    await store.selectConversation(conversation.id)
    expect(store.drafts.read(store.getState())).toMatchObject({
      text: 'Inspect the changes',
      picked: { agent: 'codex', hostId: 'desktop' },
      target: { hostId: 'desktop', destination: { kind: 'project-folder' } }
    })
    fixture.bridge.listMessages = async () => ({
      kind: 'error',
      error: { code: 'room-access-revoked', message: 'Access revoked', retryable: false }
    })
    await store.loadMessages()
    expect(store.drafts.read(original)).toEqual({ text: '', picked: null })
  } finally {
    store.dispose()
  }
})
