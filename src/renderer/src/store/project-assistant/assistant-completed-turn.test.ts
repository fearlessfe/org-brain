import { MessageSchema, type Turn } from '@orca-cloud/project-assistant-contract'
import { expect, it, vi } from 'vitest'
import {
  conversation,
  createAssistantFixture,
  message,
  ok,
  project,
  turn
} from './assistant.test-fixture'
import { createProjectAssistantStore } from './project-assistant-store'

const answer = MessageSchema.parse({
  ...message,
  id: '50000000-0000-4000-8000-000000000002',
  author: { kind: 'assistant', assistantId: 'cloud-agent' },
  text: 'Saved answer',
  sequence: 2
})
const completed: Turn = {
  ...turn,
  attempt: { ...turn.attempt, state: { kind: 'completed', messageId: answer.id } }
}

it.each(['open history', 'lose stream'] as const)(
  'shows the saved answer without replaying completed turns (%s)',
  async (scenario) => {
    const { bridge, emitTurn } = createAssistantFixture()
    const store = createProjectAssistantStore(bridge)
    const watch = vi.spyOn(bridge, 'watchTurn')
    const submit = vi.spyOn(bridge, 'submitTurn')
    const list = vi.spyOn(bridge, 'listMessages')
    const status = vi.spyOn(bridge, 'getTurn')
    const history = ok({ items: [message, answer], nextCursor: null })
    try {
      await store.start()
      await store.selectProject(project.id)
      await store.selectConversation(conversation.id)
      if (scenario === 'open history') {
        list.mockResolvedValue(history)
        status.mockResolvedValue(ok(completed))
      } else {
        list.mockResolvedValue(ok({ items: [message], nextCursor: null }))
      }
      await store.loadMessages()
      if (scenario === 'lose stream') {
        await vi.waitFor(() => expect(watch).toHaveBeenCalledOnce())
        status.mockResolvedValue(ok(completed))
        list.mockResolvedValue(history)
        emitTurn({
          kind: 'error',
          error: {
            code: 'service-unavailable',
            message: 'Event stream disconnected',
            retryable: true
          }
        })
      }
      await vi.waitFor(() => {
        expect(store.getState().turn).toMatchObject({ turn: completed, streamError: null })
        expect(store.getState().messages).toMatchObject({
          kind: 'ready',
          value: { items: [message, answer] }
        })
      })
      expect(watch).toHaveBeenCalledTimes(scenario === 'open history' ? 0 : 1)
      expect(submit).not.toHaveBeenCalled()
    } finally {
      store.dispose()
    }
  }
)
