// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QuestionRequestSchema } from '@orca-cloud/project-assistant-contract'
import { AssistantQuestion } from './AssistantQuestion'
import { createProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { createAssistantFixture, ok, turn } from '@/store/project-assistant/assistant.test-fixture'

const request = QuestionRequestSchema.parse({
  kind: 'question',
  id: '10000000-0000-4000-8000-000000000009',
  turnId: turn.id,
  attemptId: turn.attempt.id,
  expiresAt: '2026-11-16T16:00:00Z',
  serverName: 'Test server',
  questions: [
    {
      id: 'scope',
      prompt: 'Which scope?',
      options: [{ label: 'Web', description: 'Browser first' }, { label: 'Desktop' }],
      multiple: false
    },
    {
      id: 'features',
      prompt: 'Which features?',
      options: [{ label: 'Chat' }, { label: 'Search' }],
      multiple: true
    }
  ]
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
function actions() {
  return createProjectAssistantStore(createAssistantFixture().bridge).userRequests
}
it('collects single and multiple selections and custom text before continuing', async () => {
  const api = actions(),
    closed = vi.fn()
  const answer = vi
    .spyOn(api, 'answer')
    .mockResolvedValue(ok({ kind: 'answer', status: 'answered', answers: [] }))
  render(
    <AssistantQuestion request={request} availability="ready" actions={api} onClose={closed} />
  )
  expect(screen.getByRole('button', { name: 'Send answer' })).toBeDisabled()
  fireEvent.click(screen.getByRole('radio', { name: 'Web' }))
  fireEvent.click(screen.getByRole('checkbox', { name: 'Chat' }))
  fireEvent.click(screen.getByRole('checkbox', { name: 'Search' }))
  fireEvent.change(screen.getAllByLabelText('Your answer')[0], {
    target: { value: 'Mobile first.' }
  })
  fireEvent.click(screen.getByRole('button', { name: 'Send answer' }))
  await waitFor(() => expect(closed).toHaveBeenCalledOnce())
  expect(answer).toHaveBeenCalledWith(request, {
    kind: 'answer',
    answers: [
      { questionId: 'scope', selectedOptions: ['Web'], text: 'Mobile first.' },
      { questionId: 'features', selectedOptions: ['Chat', 'Search'], text: '' }
    ]
  })
})
it('keeps answers across an unconfirmed submission and permits a retry', async () => {
  const api = actions()
  const answer = vi.spyOn(api, 'answer').mockResolvedValue({
    kind: 'error',
    error: { code: 'service-unavailable', message: 'Offline', retryable: true }
  })
  render(
    <AssistantQuestion
      request={{ ...request, questions: [request.questions[0]] }}
      availability="ready"
      actions={api}
      onClose={() => {}}
    />
  )
  fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'My own answer' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send answer' }))
  await screen.findByRole('alert')
  expect(screen.getByLabelText('Your answer')).toHaveValue('My own answer')
  expect(screen.getByRole('button', { name: 'Send answer' })).toBeEnabled()
  fireEvent.click(screen.getByRole('button', { name: 'Skip question' }))
  await waitFor(() =>
    expect(answer).toHaveBeenLastCalledWith(expect.anything(), { kind: 'cancel' })
  )
})
it('disables expired questions and keeps the draft on lost contact', () => {
  const api = actions()
  const { rerender } = render(
    <AssistantQuestion
      request={request}
      availability="unavailable"
      actions={api}
      onClose={() => {}}
    />
  )
  expect(screen.getByRole('button', { name: 'Send answer' })).toBeDisabled()
  expect(screen.getByRole('status')).toHaveTextContent('could not be checked')
  rerender(
    <AssistantQuestion request={request} availability="ended" actions={api} onClose={() => {}} />
  )
  expect(screen.getByRole('button', { name: 'Close' })).toBeEnabled()
  expect(screen.queryByRole('button', { name: 'Send answer' })).not.toBeInTheDocument()
})

it('allows drafting an answer while contact is lost and submits it after recovery', async () => {
  const api = actions()
  const answer = vi
    .spyOn(api, 'answer')
    .mockResolvedValue(ok({ kind: 'answer', status: 'answered', answers: [] }))
  const question = { ...request, questions: [request.questions[0]] }
  const { rerender } = render(
    <AssistantQuestion
      request={question}
      availability="unavailable"
      actions={api}
      onClose={() => {}}
    />
  )
  expect(screen.getByRole('radio', { name: 'Web' })).toBeEnabled()
  expect(screen.getByLabelText('Your answer')).toBeEnabled()
  fireEvent.click(screen.getByRole('radio', { name: 'Web' }))
  fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'Keep my draft.' } })
  expect(screen.getByRole('button', { name: 'Send answer' })).toBeDisabled()
  expect(answer).not.toHaveBeenCalled()
  rerender(
    <AssistantQuestion request={question} availability="ready" actions={api} onClose={() => {}} />
  )
  expect(screen.getByRole('radio', { name: 'Web' })).toBeChecked()
  expect(screen.getByLabelText('Your answer')).toHaveValue('Keep my draft.')
  fireEvent.click(screen.getByRole('button', { name: 'Send answer' }))
  await waitFor(() =>
    expect(answer).toHaveBeenCalledWith(question, {
      kind: 'answer',
      answers: [{ questionId: 'scope', selectedOptions: ['Web'], text: 'Keep my draft.' }]
    })
  )
})
