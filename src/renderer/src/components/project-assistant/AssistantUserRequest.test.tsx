// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { QuestionRequestSchema } from '@orca-cloud/project-assistant-contract'
import {
  createAssistantFixture,
  message,
  ok,
  project,
  conversation,
  turn
} from '@/store/project-assistant/assistant.test-fixture'
import {
  createProjectAssistantStore,
  type ProjectAssistantStore
} from '@/store/project-assistant/project-assistant-store'
import { AssistantUserRequest } from './AssistantUserRequest'

let store: ProjectAssistantStore | undefined
afterEach(() => {
  cleanup()
  store?.dispose()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it.each(['attempt-conflict', 'not-found', 'cancelled'] as const)(
  'marks the question ended and reconciles the turn after %s',
  async (code) => {
    const fixture = createAssistantFixture()
    vi.spyOn(fixture.bridge, 'getUserRequestCapability').mockResolvedValue(
      ok({
        protocol: 'orca-user-requests-v1',
        questions: true,
        credentials: true,
        credentialUse: true,
        serverName: 'Test server'
      })
    )
    vi.spyOn(fixture.bridge, 'listMessages').mockResolvedValue(
      ok({ items: [message], nextCursor: null })
    )
    const currentStore = createProjectAssistantStore(fixture.bridge)
    store = currentStore
    await currentStore.start()
    await currentStore.selectProject(project.id)
    await currentStore.selectConversation(conversation.id)
    const request = QuestionRequestSchema.parse({
      kind: 'question',
      id: '10000000-0000-4000-8000-000000000009',
      turnId: turn.id,
      attemptId: turn.attempt.id,
      expiresAt: '2099-01-01T00:00:00Z',
      serverName: 'Test server',
      questions: [
        { id: 'scope', prompt: 'Which scope?', options: [{ label: 'Web' }], multiple: false }
      ]
    })
    const pending = vi
      .spyOn(currentStore.userRequests, 'pending')
      .mockResolvedValueOnce(ok({ request }))
      .mockResolvedValue({ kind: 'error', error: { code, message: code, retryable: false } })
    const reconnect = vi.spyOn(currentStore, 'reconnect').mockResolvedValue()
    vi.useFakeTimers()
    const view = render(
      <AssistantUserRequest store={currentStore} state={currentStore.getState()} />
    )
    expect(pending).not.toHaveBeenCalled()
    await act(async () => {
      fixture.emitTurn(
        ok({
          contractVersion: 1,
          turnId: turn.id,
          attemptId: turn.attempt.id,
          sequence: 1,
          event: { kind: 'state', state: { kind: 'extracting' } }
        })
      )
      view.rerender(<AssistantUserRequest store={currentStore} state={currentStore.getState()} />)
    })
    expect(screen.getByRole('radio', { name: 'Web' })).toBeEnabled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500)
    })
    expect(screen.getByRole('status')).toHaveTextContent('This question has ended.')
    expect(screen.getByRole('button', { name: 'Close' })).toBeEnabled()
    expect(reconnect).toHaveBeenCalledOnce()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    expect(pending).toHaveBeenCalledTimes(2)
  }
)
