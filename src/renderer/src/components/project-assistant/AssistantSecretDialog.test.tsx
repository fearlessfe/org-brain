// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  CloudSecretRequestSchema,
  ConversationSchema,
  SessionSchema,
  type CloudSecretReceipt,
  type CloudSecretRequest,
  type OperationOutput,
  type Result
} from '@orca-cloud/project-assistant-contract'
import {
  createAssistantFixture,
  conversation,
  deferred,
  ok,
  subject,
  turn
} from '@/store/project-assistant/assistant.test-fixture'
import {
  createProjectAssistantStore,
  type ProjectAssistantStore
} from '@/store/project-assistant/project-assistant-store'
import {
  initialAssistantState,
  type AssistantState
} from '@/store/project-assistant/assistant-state'
import { AssistantSecretDialog } from './AssistantSecretDialog'
import { AssistantUserRequest } from './AssistantUserRequest'

const upload = CloudSecretRequestSchema.parse({
  id: '91000000-0000-4000-8000-000000000001',
  kind: 'upload',
  turnId: turn.id,
  attemptId: turn.attempt.id,
  credentialName: 'integration-key',
  reason: 'Authenticate the integration',
  expiresAt: '2099-01-01T00:00:00Z',
  serverName: 'Cloud service'
})
let store: ProjectAssistantStore | undefined
afterEach(() => {
  cleanup()
  store?.dispose()
  localStorage.clear()
  vi.restoreAllMocks()
})

function actions() {
  return {
    submit: vi.fn(
      async (_request: CloudSecretRequest, _value: string): Promise<Result<CloudSecretReceipt>> =>
        ok({ status: 'submitted', credentialName: upload.credentialName })
    ),
    resolve: vi.fn(
      async (
        _request: CloudSecretRequest,
        decision: 'approve' | 'cancel'
      ): Promise<Result<CloudSecretReceipt>> =>
        ok({
          status: decision === 'approve' ? 'approved' : 'cancelled',
          credentialName: upload.credentialName
        })
    )
  }
}

it('defaults to declining the credential request and clears its value before submission', async () => {
  const methods = actions()
  const pending = deferred<Result<CloudSecretReceipt>>()
  methods.submit.mockImplementation(() => {
    expect(input.value).toBe('')
    return pending.promise
  })
  render(
    <AssistantSecretDialog
      request={upload}
      availability="ready"
      actions={methods}
      onClose={() => {}}
    />
  )
  const input = screen.getByLabelText<HTMLInputElement>('Secret value')
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Decline' }))
  )
  fireEvent.change(input, { target: { value: 'synthetic-never-in-chat' } })
  expect(document.body.textContent).not.toContain('synthetic-never-in-chat')
  fireEvent.click(screen.getByRole('button', { name: 'Upload secret' }))
  expect(methods.submit).toHaveBeenCalledExactlyOnceWith(upload, 'synthetic-never-in-chat')
  expect(input.value).toBe('')
  await act(async () =>
    pending.resolve(ok({ status: 'submitted', credentialName: upload.credentialName }))
  )
  expect(screen.getByRole('status').textContent).toContain('Login details saved')
  expect(document.body.innerHTML).not.toContain('synthetic-never-in-chat')
})

it('clears a typed credential before cancellation and also clears detached inputs on unmount', () => {
  const methods = actions()
  const close = vi.fn()
  const view = render(
    <AssistantSecretDialog
      request={upload}
      availability="ready"
      actions={methods}
      onClose={close}
    />
  )
  const input = screen.getByLabelText<HTMLInputElement>('Secret value')
  fireEvent.change(input, { target: { value: 'synthetic-to-decline' } })
  fireEvent.click(screen.getByRole('button', { name: 'Decline' }))
  expect(input.value).toBe('')
  expect(methods.resolve).toHaveBeenCalledExactlyOnceWith(upload, 'cancel')
  expect(close).toHaveBeenCalledOnce()
  fireEvent.change(input, { target: { value: 'synthetic-before-navigation' } })
  view.unmount()
  expect(input.value).toBe('')
})

it('submits multiline credentials without putting their text in the password field or transcript', async () => {
  const methods = actions()
  render(
    <AssistantSecretDialog
      request={upload}
      availability="ready"
      actions={methods}
      onClose={() => {}}
    />
  )
  const input = screen.getByLabelText<HTMLInputElement>('Secret value')
  const value = '-----BEGIN SYNTHETIC KEY-----\nprivate-test-material\n-----END SYNTHETIC KEY-----'
  fireEvent.paste(input, { clipboardData: { getData: () => value } })
  expect(input.value).toBe('')
  expect(document.body.innerHTML).not.toContain('private-test-material')
  fireEvent.click(screen.getByRole('button', { name: 'Upload secret' }))
  expect(methods.submit).toHaveBeenCalledExactlyOnceWith(upload, value)
  await screen.findByText(
    'Login details saved for your account. The agent can find them for future tasks without seeing the secret.'
  )
})

it('clears input and disables submission when the pending request cannot be checked', () => {
  const methods = actions()
  const view = render(
    <AssistantSecretDialog
      request={upload}
      availability="ready"
      actions={methods}
      onClose={() => {}}
    />
  )
  const input = screen.getByLabelText<HTMLInputElement>('Secret value')
  fireEvent.change(input, { target: { value: 'synthetic-network-interruption' } })
  view.rerender(
    <AssistantSecretDialog
      request={upload}
      availability="unavailable"
      actions={methods}
      onClose={() => {}}
    />
  )
  expect(input.value).toBe('')
  expect(screen.queryByLabelText('Secret value')).toBeNull()
  expect(screen.getByRole('alert').textContent).toContain('could not be checked')
  expect(methods.submit).not.toHaveBeenCalled()
  expect(methods.resolve).not.toHaveBeenCalled()
})

it('shows the exact invocation and consumes only one approval while it is pending', async () => {
  const use = CloudSecretRequestSchema.parse({
    ...upload,
    kind: 'use',
    command: {
      program: '/usr/bin/integration',
      argv: ['--target', 'example.test'],
      cwd: '/workspace',
      delivery: { kind: 'env', name: 'INTEGRATION_KEY' }
    }
  })
  const methods = actions()
  const pending = deferred<Result<CloudSecretReceipt>>()
  methods.resolve.mockReturnValue(pending.promise)
  render(
    <AssistantSecretDialog
      request={use}
      availability="ready"
      actions={methods}
      onClose={() => {}}
    />
  )
  expect(
    screen.getByText('"/usr/bin/integration"\n"--target"\n"example.test"', {
      exact: true,
      normalizer: (value) => value
    })
  ).toBeDefined()
  expect(screen.getByText('Environment variable INTEGRATION_KEY')).toBeDefined()
  const allow = screen.getByRole('button', { name: 'Allow once' })
  fireEvent.click(allow)
  fireEvent.click(allow)
  expect(methods.resolve).toHaveBeenCalledExactlyOnceWith(use, 'approve')
  await act(async () =>
    pending.resolve(ok({ status: 'approved', credentialName: use.credentialName }))
  )
  expect(screen.getByRole('status').textContent).toContain('Approved for this command')
})

function cloudState(): AssistantState {
  return {
    ...initialAssistantState(),
    session: {
      kind: 'ready',
      value: SessionSchema.parse({ kind: 'signed-in', subject, email: 'fixture@example.test' })
    },
    secretCapability: {
      kind: 'ready',
      value: {
        protocol: 'orca-cloud-secrets-v1',
        input: true,
        use: true,
        serverName: 'Cloud service'
      }
    },
    conversationId: conversation.id,
    conversations: {
      kind: 'ready',
      value: {
        items: [
          ConversationSchema.parse({
            ...conversation,
            resourceId: `project-assistant:workspace-agent:${conversation.projectId}`
          })
        ],
        nextCursor: null
      }
    },
    turn: {
      turn: { ...turn, attempt: { ...turn.attempt, state: { kind: 'extracting' } } },
      text: '',
      sequence: 0,
      savedContextVersion: null,
      streamError: null
    }
  }
}

it.each(['submitted', 'approved', 'succeeded'] as const)(
  'closes a completed credential request without a Done click when the server returns %s',
  async (status) => {
    const request =
      status === 'submitted'
        ? upload
        : CloudSecretRequestSchema.parse({
            ...upload,
            kind: 'use',
            command: {
              program: '/usr/bin/integration',
              argv: [],
              cwd: '/workspace',
              delivery: { kind: 'stdin' }
            }
          })
    store = createProjectAssistantStore(createAssistantFixture().bridge)
    vi.spyOn(store.secrets, 'pending').mockResolvedValue(ok({ request }))
    const pending = deferred<Result<CloudSecretReceipt>>()
    const resolve = vi.spyOn(store.secrets, 'resolve').mockReturnValue(pending.promise)
    const submit = vi.spyOn(store.secrets, 'submit').mockReturnValue(pending.promise)
    render(<AssistantUserRequest store={store} state={cloudState()} />)
    if (status === 'submitted') {
      fireEvent.change(await screen.findByLabelText('Secret value'), {
        target: { value: 'synthetic-credential' }
      })
      fireEvent.click(screen.getByRole('button', { name: 'Upload secret' }))
    } else {
      fireEvent.click(await screen.findByRole('button', { name: 'Allow once' }))
    }
    expect(screen.getByRole('dialog')).toBeDefined()
    await act(async () => pending.resolve(ok({ status, credentialName: request.credentialName })))
    expect(screen.queryByRole('dialog')).toBeNull()
    if (status === 'submitted') {
      expect(submit).toHaveBeenCalledExactlyOnceWith(request, 'synthetic-credential')
      expect(resolve).not.toHaveBeenCalled()
    } else {
      expect(resolve).toHaveBeenCalledExactlyOnceWith(request, 'approve')
    }
  }
)

it.each(['failed', 'missing', 'unavailable', 'busy'] as const)(
  'keeps the dialog open when the server returns %s',
  async (status) => {
    const methods = actions()
    methods.submit.mockResolvedValue(ok({ status, credentialName: upload.credentialName }))
    const close = vi.fn()
    render(
      <AssistantSecretDialog
        request={upload}
        availability="ready"
        actions={methods}
        onClose={close}
      />
    )
    fireEvent.change(screen.getByLabelText('Secret value'), {
      target: { value: 'synthetic-credential' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Upload secret' }))
    await screen.findByRole('alert')
    expect(screen.getByRole('dialog')).toBeDefined()
    expect(close).not.toHaveBeenCalled()
  }
)

it('clears the form when leaving the conversation without implicitly approving or declining it', async () => {
  store = createProjectAssistantStore(createAssistantFixture().bridge)
  vi.spyOn(store.secrets, 'pending').mockResolvedValue(ok({ request: upload }))
  const resolve = vi.spyOn(store.secrets, 'resolve')
  const state = cloudState()
  const view = render(<AssistantUserRequest store={store} state={state} />)
  const input = await screen.findByLabelText<HTMLInputElement>('Secret value')
  fireEvent.change(input, { target: { value: 'synthetic-navigation-value' } })
  view.rerender(<AssistantUserRequest store={store} state={{ ...state, conversationId: null }} />)
  expect(input.value).toBe('')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(resolve).not.toHaveBeenCalled()
})

it('ignores a late pending request after the signed-in account changes', async () => {
  store = createProjectAssistantStore(createAssistantFixture().bridge)
  const pending = deferred<Result<OperationOutput<'getSecretRequest'>>>()
  vi.spyOn(store.secrets, 'pending').mockReturnValue(pending.promise)
  const state = cloudState()
  const view = render(<AssistantUserRequest store={store} state={state} />)
  view.rerender(
    <AssistantUserRequest
      store={store}
      state={{ ...state, session: { kind: 'ready', value: { kind: 'signed-out' } } }}
    />
  )
  await act(async () => pending.resolve(ok({ request: upload })))
  expect(screen.queryByRole('dialog')).toBeNull()
})
