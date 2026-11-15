// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { SnapshotSchema } from '@orca-cloud/project-assistant-contract'
import {
  createAssistantFixture,
  context,
  message,
  subject,
  turn
} from '@/store/project-assistant/assistant.test-fixture'
import { createProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantConversationMemory } from './AssistantConversationMemory'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
it('shows derived summary coverage and opens an authorized original through a single source lookup', async () => {
  const { bridge } = createAssistantFixture()
  const read = vi.spyOn(bridge, 'getMessage').mockResolvedValue({ kind: 'ok', value: message })
  const scan = vi.spyOn(bridge, 'listConversations')
  const store = createProjectAssistantStore(bridge)
  await store.start()
  await store.selectProject(context.projectId)
  await store.selectConversation(message.conversationId)
  scan.mockClear()
  const checkpoint = {
    kind: 'conversation-checkpoint',
    version: 1,
    revision: 1,
    id: '91000000-0000-4000-8000-000000000001',
    conversationId: message.conversationId,
    epoch: 0,
    cursor: 13,
    coveredTurns: 13,
    throughSequence: 26,
    content: {
      goal: [
        { text: 'Deliver the migration', sources: [{ messageId: message.id, quote: message.text }] }
      ],
      progress: [],
      next: [],
      open: [],
      facts: []
    }
  }
  const snapshot = SnapshotSchema.parse({
    id: '92000000-0000-4000-8000-000000000001',
    subject,
    projectId: context.projectId,
    attemptId: turn.attempt.id,
    context,
    memory: { kind: 'degraded', reason: 'unavailable', records: [] },
    history: [],
    currentMessage: message,
    plan: null,
    input: {
      provider: 'anthropic',
      model: 'fixture',
      templateVersion: 'project-context-input-v4',
      system: 'fixture',
      messages: [{ role: 'user', content: JSON.stringify({ conversationCheckpoint: checkpoint }) }],
      maxOutputTokens: 100
    },
    inputFingerprint: 'a'.repeat(64),
    budget: {
      inputTokens: 24000,
      contextTokens: 12000,
      countedInputTokens: 100,
      counterVersion: 'fixture'
    }
  })
  render(<AssistantConversationMemory snapshot={snapshot} store={store} />)
  expect(
    screen.getByText('13 completed turns summarized, through source message 26.')
  ).toBeDefined()
  expect(
    screen.getByText('Derived task notes. Current saved context takes priority.')
  ).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: 'View source message' }))
  await vi.waitFor(() =>
    expect(store.getState().source).toMatchObject({ kind: 'ready', value: message })
  )
  expect(read).toHaveBeenCalledExactlyOnceWith({ messageId: message.id })
  expect(scan).not.toHaveBeenCalled()
  store.dispose()
})
