// @vitest-environment happy-dom
import { useSyncExternalStore } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  createAssistantFixture,
  deferred,
  ok
} from '@/store/project-assistant/assistant.test-fixture'
import {
  createProjectAssistantStore,
  type ProjectAssistantStore
} from '@/store/project-assistant/project-assistant-store'
import type { ProjectAssistantBridge } from '@orca-cloud/project-assistant-contract'
import { AssistantAuth } from './AssistantAuth'

let store: ProjectAssistantStore | undefined

afterEach(() => {
  cleanup()
  store?.dispose()
  vi.restoreAllMocks()
})

function Account({ store }: { store: ProjectAssistantStore }) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  return <AssistantAuth store={store} state={state} />
}

async function setup() {
  const { bridge } = createAssistantFixture()
  vi.spyOn(bridge, 'getSession').mockResolvedValue(ok({ kind: 'signed-out' }))
  store = createProjectAssistantStore(bridge)
  await store.start()
  render(<Account store={store} />)
  return bridge
}

function enterCredentials(email = 'person@example.test', password = 'a unique password') {
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: email } })
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } })
}

it('keeps the email, clears passwords and focuses the email when switching forms', async () => {
  await setup()
  enterCredentials()
  fireEvent.click(screen.getByRole('button', { name: 'Show password' }))
  expect(screen.getByLabelText('Password').getAttribute('type')).toBe('text')
  fireEvent.click(screen.getByRole('button', { name: 'Create account' }))
  expect(screen.getByRole('heading').textContent).toBe('Create account')
  expect(screen.getByLabelText('Email').getAttribute('value')).toBe('person@example.test')
  expect(screen.getByLabelText('Password').getAttribute('value')).toBe('')
  expect(screen.getByLabelText('Password').getAttribute('type')).toBe('password')
  expect(document.activeElement).toBe(screen.getByLabelText('Email'))
  expect(screen.queryByRole('button', { name: 'Forgot password?' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Back to sign in' }))
  fireEvent.click(screen.getByRole('button', { name: 'Forgot password?' }))
  expect(screen.getByRole('heading').textContent).toBe('Reset password')
  expect(screen.queryByLabelText('Password')).toBeNull()
})

it('validates on blur and submit, focuses the first invalid field and normalizes email only', async () => {
  const bridge = await setup()
  const signUp = vi.spyOn(bridge, 'signUp')
  fireEvent.click(screen.getByRole('button', { name: 'Create account' }))
  const email = screen.getByLabelText('Email')
  fireEvent.change(email, { target: { value: 'wrong' } })
  fireEvent.blur(email)
  expect(email.getAttribute('aria-invalid')).toBe('true')
  expect(screen.getByRole('alert').textContent).toBe('Enter a valid email address.')
  fireEvent.submit(screen.getByRole('button', { name: 'Create account' }).closest('form')!)
  expect(signUp).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(email)
  fireEvent.change(email, { target: { value: ' person@example.test ' } })
  fireEvent.submit(screen.getByRole('button', { name: 'Create account' }).closest('form')!)
  expect(document.activeElement).toBe(screen.getByLabelText('Password'))
  fireEvent.change(screen.getByLabelText('Password'), {
    target: { value: ' password with spaces ' }
  })
  fireEvent.submit(screen.getByRole('button', { name: 'Create account' }).closest('form')!)
  await waitFor(() => expect(screen.getByRole('heading').textContent).toBe('Check your email'))
  expect(signUp).toHaveBeenCalledExactlyOnceWith({
    email: 'person@example.test',
    password: ' password with spaces '
  })
  expect(screen.getByRole('status').textContent).toContain('person@example.test')
  expect(screen.queryByLabelText('Password')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Edit email address' }))
  expect(screen.getByRole('heading').textContent).toBe('Create account')
  expect(document.activeElement).toBe(screen.getByLabelText('Email'))
  expect(screen.getByLabelText('Password').getAttribute('value')).toBe('')
})

it('blocks duplicate submissions while registration is pending and retains drafts on failure', async () => {
  const bridge = await setup()
  const response = deferred<Awaited<ReturnType<ProjectAssistantBridge['signUp']>>>()
  const signUp = vi.spyOn(bridge, 'signUp').mockReturnValueOnce(response.promise)
  fireEvent.click(screen.getByRole('button', { name: 'Create account' }))
  enterCredentials()
  const submit = screen.getByRole('button', { name: 'Create account' })
  const form = submit.closest('form')!
  fireEvent.submit(form)
  fireEvent.submit(form)
  expect(signUp).toHaveBeenCalledTimes(1)
  expect(submit.hasAttribute('disabled')).toBe(true)
  expect(screen.getByLabelText('Email').hasAttribute('disabled')).toBe(true)
  expect(screen.getByRole('button', { name: 'Back to sign in' }).hasAttribute('disabled')).toBe(
    true
  )
  await waitFor(() => expect(submit.textContent).toContain('Creating account…'))
  response.resolve({
    kind: 'error',
    error: { code: 'service-unavailable', message: 'Try again later.', retryable: true }
  })
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Try again later.'))
  expect(screen.getByLabelText('Password').getAttribute('value')).toBe('a unique password')
  expect(submit.hasAttribute('disabled')).toBe(false)
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'other@example.test' } })
  expect(screen.queryByRole('alert')).toBeNull()
})

it('shows a distinct recovery confirmation without claiming an account exists', async () => {
  const bridge = await setup()
  const reset = vi.spyOn(bridge, 'requestPasswordReset')
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'person@example.test' } })
  fireEvent.click(screen.getByRole('button', { name: 'Forgot password?' }))
  fireEvent.submit(screen.getByRole('button', { name: 'Send reset email' }).closest('form')!)
  await waitFor(() => expect(screen.getByRole('heading').textContent).toBe('Check your email'))
  expect(reset).toHaveBeenCalledExactlyOnceWith({ email: 'person@example.test' })
  expect(screen.getByRole('status').textContent).toContain('If an account exists')
  fireEvent.click(screen.getByRole('button', { name: 'Back to sign in' }))
  expect(screen.getByRole('heading').textContent).toBe('Sign in to Workspaces')
  expect(screen.getByLabelText('Email').getAttribute('value')).toBe('person@example.test')
})
