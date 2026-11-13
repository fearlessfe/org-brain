// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { StrictMode, useState, useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TurnSchema,
  ConversationSchema,
  MessageSchema,
  PlanSchema,
  type TurnMode
} from '@orca-cloud/project-assistant-contract'
import {
  createProjectAssistantStore,
  type ProjectAssistantStore
} from '@/store/project-assistant/project-assistant-store'
import {
  context,
  deferred,
  conversation,
  message,
  createAssistantFixture,
  ok,
  planVersion,
  project,
  turn
} from '@/store/project-assistant/assistant.test-fixture'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AssistantComposer } from './AssistantComposer'
import { AssistantContext } from './AssistantContext'
import { AssistantTurn } from './AssistantTurn'
import { AssistantPlans } from './AssistantPlans'
import { ProjectAssistantView } from './ProjectAssistantView'

const stores: ProjectAssistantStore[] = []
afterEach(() => {
  cleanup()
  stores.splice(0).forEach((store) => store.dispose())
  vi.restoreAllMocks()
})
async function setup() {
  const fixture = createAssistantFixture()
  const store = createProjectAssistantStore(fixture.bridge)
  stores.push(store)
  await store.start()
  await store.selectProject(project.id)
  await store.selectConversation(conversation.id)
  return { ...fixture, store }
}
function LiveContext({ store }: { store: ProjectAssistantStore }) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  return <AssistantContext store={store} state={state} readOnly={false} />
}
function LiveComposer({
  store,
  initialMode
}: {
  store: ProjectAssistantStore
  initialMode?: TurnMode
}) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  const [mode, setMode] = useState<TurnMode>(initialMode ?? { kind: 'chat' })
  return (
    <TooltipProvider>
      <AssistantComposer
        store={store}
        state={state}
        readOnly={false}
        mode={mode}
        setMode={setMode}
      />
    </TooltipProvider>
  )
}
function submit(button: HTMLElement) {
  const form = button.closest('form')
  if (!form) {
    throw new Error('Expected a form submit control')
  }
  fireEvent.submit(form)
}
describe('project assistant user flows', () => {
  it('creates a workspace with only a name and opens its context', async () => {
    const fixture = createAssistantFixture()
    const create = vi.spyOn(fixture.bridge, 'createProject')
    render(<ProjectAssistantView bridge={fixture.bridge} />)
    fireEvent.keyDown(await screen.findByRole('button', { name: 'Switch workspace' }), {
      key: 'Enter'
    })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'New workspace' }))
    const name = screen.getByLabelText('Workspace name')
    const form = name.closest('form')
    expect(form?.querySelectorAll('input, textarea, select')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled()
    fireEvent.change(name, { target: { value: project.name } })
    submit(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(create).toHaveBeenCalledOnce())
    expect(create).toHaveBeenCalledWith({ name: project.name, requestId: expect.any(String) })
    expect(await screen.findByRole('button', { name: 'Workspace details' })).toHaveAttribute(
      'aria-expanded',
      'false'
    )
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Workspace details' }))
    expect(screen.getByRole('heading', { name: project.name })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'Context' }))
    expect(await screen.findByRole('button', { name: 'Add context' })).toBeInTheDocument()
  })

  it('shows the cloud agent transcript without a conversation heading or Back button', async () => {
    const fixture = createAssistantFixture()
    const agent = ConversationSchema.parse({
      ...conversation,
      id: '30000000-0000-4000-8000-000000000004',
      title: 'Cloud agent',
      resourceId: `project-assistant:workspace-agent:${project.id}`
    })
    const reply = MessageSchema.parse({
      ...message,
      id: '50000000-0000-4000-8000-000000000002',
      conversationId: agent.id,
      author: { kind: 'assistant', assistantId: agent.resourceId },
      text: 'I will use the workspace context.',
      sequence: 2
    })
    vi.spyOn(fixture.bridge, 'listConversations').mockResolvedValue(
      ok({ items: [agent, conversation], nextCursor: null })
    )
    vi.spyOn(fixture.bridge, 'listMessages').mockResolvedValue(
      ok({
        items: [{ ...message, conversationId: agent.id }, reply],
        nextCursor: null
      })
    )
    render(<ProjectAssistantView bridge={fixture.bridge} onClose={vi.fn()} />)
    const entry = await screen.findByRole('button', { name: 'Cloud agent' })
    fireEvent.click(entry)
    expect(entry).toHaveAttribute('aria-current', 'page')
    expect(screen.queryByRole('heading', { name: 'Cloud agent' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Back$/ })).not.toBeInTheDocument()
    expect(screen.getByLabelText('Message')).toHaveAttribute('rows', '1')
    expect((await screen.findByText(message.text)).closest('article')).toHaveClass('items-end')
    expect(screen.getByText(message.text)).toHaveClass('bg-primary')
    expect(screen.getByText(reply.text).closest('article')).not.toHaveClass('items-end')
  })

  it('keeps context draft and original base version after conflict and reload', async () => {
    const { bridge, store } = await setup()
    const patch = vi.spyOn(bridge, 'patchContext').mockResolvedValue({
      kind: 'error',
      error: { code: 'version-conflict', message: 'Changed', currentVersion: 1, retryable: false }
    })
    render(<LiveContext store={store} />)
    fireEvent.click(screen.getByRole('button', { name: 'Add context' }))
    fireEvent.change(screen.getByLabelText('Context text'), {
      target: { value: 'Keep my edited requirement' }
    })
    submit(screen.getByRole('button', { name: 'Save context' }))
    await waitFor(() => expect(patch).toHaveBeenCalledOnce())
    expect(screen.getByLabelText('Context text')).toHaveValue('Keep my edited requirement')
    vi.spyOn(bridge, 'getContext').mockResolvedValue(ok({ ...context, version: 1 }))
    await act(async () => {
      await store.loadContext()
    })
    expect(screen.getByLabelText('Context text')).toHaveValue('Keep my edited requirement')
    expect(screen.getByText(/Editing from context version 0/)).toBeInTheDocument()
    expect(screen.queryByText(/Context saved as/)).not.toBeInTheDocument()
    fireEvent.click(
      screen.getByRole('button', { name: 'I reviewed the latest version; use it as the base' })
    )
    submit(screen.getByRole('button', { name: 'Save context' }))
    await waitFor(() =>
      expect(patch).toHaveBeenLastCalledWith(expect.objectContaining({ expectedVersion: 1 }))
    )
  })
  it('keeps offline composer draft and reuses its request id for an unchanged retry', async () => {
    const { bridge, store } = await setup()
    const send = vi
      .spyOn(bridge, 'submitTurn')
      .mockResolvedValueOnce({
        kind: 'error',
        error: { code: 'service-unavailable', message: 'Offline', retryable: true }
      })
      .mockResolvedValueOnce(ok(turn))
    render(<LiveComposer store={store} />)
    fireEvent.change(screen.getByLabelText('Message'), {
      target: { value: 'Prepare a launch plan' }
    })
    submit(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(store.getState().pending).toBeNull())
    expect(screen.getByLabelText('Message')).toHaveValue('Prepare a launch plan')
    submit(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    expect(send.mock.calls[0]?.[0].requestId).toBe(send.mock.calls[1]?.[0].requestId)
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
  })
  it('leaves a submitted revision mode without losing a draft typed during submission', async () => {
    const { bridge, store } = await setup()
    const pending = deferred<Awaited<ReturnType<typeof bridge.submitTurn>>>()
    vi.spyOn(bridge, 'submitTurn').mockReturnValueOnce(pending.promise)
    render(
      <LiveComposer
        store={store}
        initialMode={{ kind: 'revise-plan', planId: planVersion.planId, expectedPlanVersion: 1 }}
      />
    )
    fireEvent.change(screen.getByLabelText('Revision request'), {
      target: { value: 'First revision' }
    })
    submit(screen.getByRole('button', { name: 'Send' }))
    fireEvent.change(screen.getByLabelText('Revision request'), { target: { value: 'Next draft' } })
    await act(async () => {
      pending.resolve(ok(turn))
    })
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('Next draft'))
    expect(screen.queryByText(/Revise plan version 1/)).not.toBeInTheDocument()
  })

  it('keeps a way back before an account is connected', async () => {
    const fixture = createAssistantFixture()
    fixture.emitSession({ kind: 'signed-out' })
    const close = vi.fn()
    render(<ProjectAssistantView bridge={fixture.bridge} onClose={close} />)
    await screen.findByRole('button', { name: 'Sign in' })
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(close).toHaveBeenCalledOnce()
  })

  it('sends with Enter and preserves Shift+Enter and IME composition', async () => {
    const { bridge, store } = await setup()
    const send = vi.spyOn(bridge, 'submitTurn')
    render(<LiveComposer store={store} />)
    const input = screen.getByLabelText('Message')
    fireEvent.change(input, { target: { value: '中文输入' } })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(send).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    expect(send).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Enter', isComposing: false })
    await waitFor(() => expect(send).toHaveBeenCalledOnce())
  })
  it('replaces Send with Stop during a request and cancels from the composer', async () => {
    const { bridge, store } = await setup()
    const cancel = vi.spyOn(bridge, 'cancelTurn')
    render(<LiveComposer store={store} />)
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Hello' } })
    submit(screen.getByRole('button', { name: 'Send' }))
    const stop = await screen.findByRole('button', { name: 'Stop' })
    expect(stop.closest('form')).not.toBeNull()
    await waitFor(() => expect(stop).toBeEnabled())
    fireEvent.click(stop)
    await waitFor(() => expect(cancel).toHaveBeenCalledOnce())
    expect(cancel).toHaveBeenCalledWith(
      expect.objectContaining({ turnId: turn.id, expectedAttemptId: turn.attempt.id })
    )
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled())
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()
  })

  it.each(['queued', 'extracting', 'streaming', 'completed', 'cancelled'] as const)(
    'shows a composer stop control only while %s is active',
    async (kind) => {
      const { store } = await setup()
      const turnState =
        kind === 'streaming'
          ? { kind, snapshotId: '80000000-0000-4000-8000-000000000001', checkpoint: 0 }
          : kind === 'completed'
            ? { kind, messageId: message.id }
            : kind === 'cancelled'
              ? { kind, checkpoint: 0 }
              : { kind }
      const parsed = TurnSchema.parse({ ...turn, attempt: { ...turn.attempt, state: turnState } })
      const state: AssistantState = {
        ...store.getState(),
        turn: { turn: parsed, text: '', sequence: 0, savedContextVersion: null, streamError: null }
      }
      render(
        <TooltipProvider>
          <AssistantComposer
            store={store}
            state={state}
            readOnly={false}
            mode={{ kind: 'chat' }}
            setMode={() => {}}
          />
        </TooltipProvider>
      )
      if (kind === 'queued' || kind === 'extracting' || kind === 'streaming') {
        expect(screen.getByRole('button', { name: 'Stop' })).toBeEnabled()
        expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument()
      } else {
        expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument()
      }
    }
  )

  it('shows the context receipt separately from an incomplete answer', async () => {
    const { store } = await setup()
    render(
      <AssistantTurn
        store={store}
        busy={false}
        readOnly={false}
        view={{
          turn: {
            ...turn,
            attempt: {
              ...turn.attempt,
              state: {
                kind: 'failed',
                error: { code: 'model-failed', message: 'Provider failed', retryable: true }
              }
            }
          },
          text: 'Partial result',
          sequence: 3,
          savedContextVersion: 2,
          streamError: null
        }}
      />
    )
    expect(screen.getByText('Context saved as version 2.')).toBeInTheDocument()
    expect(
      screen.getByText('Your context was saved. This answer did not finish.')
    ).toBeInTheDocument()
    expect(screen.getByText('Partial result')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry generation' })).toBeInTheDocument()
  })
  it('shows stale plan context and routes explicit revision to the selected immutable version', async () => {
    const { store } = await setup()
    const compose = vi.fn()
    const state: AssistantState = {
      ...store.getState(),
      context: { kind: 'ready', value: { ...context, version: 2 } },
      planVersion: { kind: 'ready', value: planVersion }
    }
    render(<AssistantPlans store={store} state={state} readOnly={false} compose={compose} />)
    expect(
      screen.getByText(
        'Workspace context has changed since this plan was generated. Review the plan before using it.'
      )
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Revise this version' }))
    expect(compose).toHaveBeenCalledWith({
      kind: 'revise-plan',
      planId: planVersion.planId,
      expectedPlanVersion: 1
    })
  })
  it('keeps a historical plan visible and requires opening the latest version before revision', async () => {
    const { store } = await setup()
    const latest = PlanSchema.parse({
      id: planVersion.planId,
      projectId: project.id,
      title: 'Launch',
      currentVersion: 2,
      contextVersion: 0
    })
    const state: AssistantState = {
      ...store.getState(),
      plans: { kind: 'ready', value: { items: [latest], nextCursor: null } },
      planVersion: { kind: 'ready', value: planVersion }
    }
    const open = vi.spyOn(store, 'loadPlanVersion')
    render(<AssistantPlans store={store} state={state} readOnly={false} compose={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Revise this version' })).toBeDisabled()
    expect(screen.getByText('Plan v1 · context v0')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Open latest version (v2)' }))
    expect(open).toHaveBeenCalledWith(planVersion.planId, 2, true)
  })

  it('renders the standalone entry, handles strict lifecycle cleanup, and clears project UI on logout', async () => {
    const fixture = createAssistantFixture()
    render(
      <StrictMode>
        <ProjectAssistantView bridge={fixture.bridge} />
      </StrictMode>
    )
    expect(await screen.findByRole('button', { name: 'Workspace details' })).toHaveAttribute(
      'aria-expanded',
      'false'
    )
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Workspace details' }))
    expect(screen.getByRole('heading', { name: project.name })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^Account$/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: project.name })).not.toBeInTheDocument()
    cleanup()
    expect(
      fixture.sessionListeners.size + fixture.projectListeners.size + fixture.turnListeners.size
    ).toBe(0)
  })
})
