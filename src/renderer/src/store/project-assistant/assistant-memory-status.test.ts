import { afterEach, expect, it, vi } from 'vitest'
import { createProjectAssistantStore, type ProjectAssistantStore } from './project-assistant-store'
import {
  createAssistantFixture,
  deferred,
  ok,
  project,
  context,
  conversation,
  turn
} from './assistant.test-fixture'

const stores: ProjectAssistantStore[] = []
afterEach(() => {
  stores.splice(0).forEach((store) => store.dispose())
})

it.each(['project', 'session'] as const)(
  'discards memory status arriving after a %s change',
  async (scope) => {
    const fixture = createAssistantFixture()
    const store = createProjectAssistantStore(fixture.bridge)
    stores.push(store)
    await store.start()
    await store.selectProject(project.id)
    const pending = deferred<Awaited<ReturnType<typeof fixture.bridge.getMemoryStatus>>>()
    vi.spyOn(fixture.bridge, 'getMemoryStatus')
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue(
        ok({ kind: 'pending', contextVersion: 0, cleanup: { kind: 'clear-at-last-check' } })
      )
    const reading = store.loadMemoryStatus()
    if (scope === 'project') {
      await store.selectProject(project.id)
    } else {
      fixture.emitSession({ kind: 'signed-out' })
    }
    pending.resolve(
      ok({ kind: 'synced', contextVersion: 0, cleanup: { kind: 'clear-at-last-check' } })
    )
    await reading
    expect(store.getState().memoryStatus).toEqual(
      scope === 'session'
        ? { kind: 'idle' }
        : {
            kind: 'ready',
            value: { kind: 'pending', contextVersion: 0, cleanup: { kind: 'clear-at-last-check' } }
          }
    )
  }
)

it.each(['notification', 'completion'] as const)(
  'refreshes a previously synchronized index after discussion %s without a context edit',
  async (trigger) => {
    const fixture = createAssistantFixture()
    const store = createProjectAssistantStore(fixture.bridge)
    stores.push(store)
    await store.start()
    await store.selectProject(project.id)
    await store.selectConversation(conversation.id)
    await store.submit({
      conversationId: conversation.id,
      requestId: turn.requestId,
      text: 'An unconfirmed discussion',
      mode: { kind: 'chat' }
    })
    expect(store.getState().memoryStatus).toMatchObject({
      kind: 'ready',
      value: { kind: 'synced' }
    })
    const pending = deferred<Awaited<ReturnType<typeof fixture.bridge.getMemoryStatus>>>()
    vi.spyOn(fixture.bridge, 'getMemoryStatus').mockReturnValue(pending.promise)
    if (trigger === 'notification') {
      fixture.emitProject(ok({ projectId: project.id, kind: 'turn', sequence: 1 }))
    } else {
      fixture.emitTurn(
        ok({
          contractVersion: 1,
          turnId: turn.id,
          attemptId: turn.attempt.id,
          sequence: 1,
          event: { kind: 'state', state: { kind: 'completed', messageId: turn.messageId } }
        })
      )
    }
    expect(store.getState().memoryStatus).toEqual({ kind: 'loading' })
    pending.resolve(
      ok({ kind: 'pending', contextVersion: 0, cleanup: { kind: 'clear-at-last-check' } })
    )
    await vi.waitFor(() =>
      expect(store.getState().memoryStatus).toMatchObject({
        kind: 'ready',
        value: { kind: 'pending' }
      })
    )
    expect(store.getState().context).toEqual({ kind: 'ready', value: context })
  }
)
