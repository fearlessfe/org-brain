import { createNonSecureContextUuid as createBrowserUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ContextVersionSchema,
  SessionSchema,
  TurnEventSchema,
  type OperationOutput,
  type Result
} from '@orca-cloud/project-assistant-contract'
import { createProjectAssistantStore, type ProjectAssistantStore } from './project-assistant-store'
import {
  context,
  conversation,
  createAssistantFixture,
  deferred,
  message,
  ok,
  otherProject,
  otherSubject,
  project,
  turn
} from './assistant.test-fixture'

const stores: ProjectAssistantStore[] = []
afterEach(() => {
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
describe('project assistant renderer ownership', () => {
  it('clears sensitive state and rejects late reads after account switching', async () => {
    const { bridge, store, emitSession } = await setup()
    const pending = deferred<Result<OperationOutput<'listMessages'>>>()
    vi.spyOn(bridge, 'listMessages').mockReturnValueOnce(pending.promise)
    const reading = store.loadMessages()
    vi.spyOn(bridge, 'listProjects').mockResolvedValue(
      ok({ items: [otherProject], nextCursor: null })
    )
    emitSession(
      SessionSchema.parse({ kind: 'signed-in', subject: otherSubject, email: 'other@example.test' })
    )
    pending.resolve(ok({ items: [message], nextCursor: null }))
    await reading
    expect(store.getState().projectId).toBe(otherProject.id)
    expect(store.getState().messages).toEqual({ kind: 'idle' })
    expect(store.getState().turn).toBeNull()
  })
  it('rejects a request from an earlier visit to the same project', async () => {
    const { bridge, store } = await setup()
    const pending = deferred<Result<OperationOutput<'getContext'>>>()
    vi.spyOn(bridge, 'getContext').mockReturnValueOnce(pending.promise)
    const reading = store.loadContext()
    await store.selectProject(otherProject.id)
    await store.selectProject(project.id)
    pending.resolve(ok({ ...context, version: 99 }))
    await reading
    expect(store.getState().context).toEqual({ kind: 'ready', value: context })
  })
  it('disposes all listeners including a subscription handshake that finishes late', async () => {
    const { bridge, store, sessionListeners, projectListeners, turnListeners } = await setup()
    const pending = deferred<Awaited<ReturnType<typeof bridge.watchTurn>>>()
    const unsubscribe = vi.fn()
    vi.spyOn(bridge, 'watchTurn').mockReturnValueOnce(pending.promise)
    await store.submit({
      conversationId: conversation.id,
      requestId: createBrowserUuid(),
      text: 'Question',
      mode: { kind: 'chat' }
    })
    store.dispose()
    pending.resolve(ok({ unsubscribe }))
    await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledOnce())
    expect(sessionListeners.size + projectListeners.size + turnListeners.size).toBe(0)
  })
  it('keeps local sign-out when the remote sign-out fails', async () => {
    const { bridge, store } = await setup()
    vi.spyOn(bridge, 'signOut').mockRejectedValueOnce(new Error('private response must not leak'))
    await store.auth.signOut()
    expect(store.getState().session).toEqual({ kind: 'ready', value: { kind: 'signed-out' } })
    expect(store.getState().selectedProject).toBeNull()
    expect(store.getState().actionError?.message).not.toContain('private')
  })
  it('does not reuse a cached original after the source endpoint denies access', async () => {
    const { bridge, store } = await setup()
    vi.spyOn(bridge, 'listMessages').mockResolvedValue(ok({ items: [message], nextCursor: null }))
    await store.loadMessages()
    vi.spyOn(bridge, 'getMessage').mockResolvedValue({
      kind: 'error',
      error: { code: 'not-found', message: 'Resource not found', retryable: false }
    })
    await store.showSource({ kind: 'message', messageId: message.id })
    expect(store.getState().source).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
  })
  it('does not reopen a source dialog dismissed during its request', async () => {
    const { bridge, store } = await setup()
    const pending = deferred<Result<OperationOutput<'listMessages'>>>()
    vi.spyOn(bridge, 'listMessages').mockReturnValueOnce(pending.promise)
    const reading = store.showSource({ kind: 'message', messageId: message.id })
    await vi.waitFor(() => expect(bridge.listMessages).toHaveBeenCalled())
    store.closeSource()
    pending.resolve(ok({ items: [message], nextCursor: null }))
    await reading
    expect(store.getState().source).toEqual({ kind: 'idle' })
  })
})
describe('project assistant generation and mutations', () => {
  it('does not let an older context read overwrite a successful save', async () => {
    const { bridge, store } = await setup()
    const pending = deferred<Result<OperationOutput<'getContext'>>>()
    vi.spyOn(bridge, 'getContext').mockReturnValueOnce(pending.promise)
    const reading = store.loadContext()
    vi.spyOn(bridge, 'patchContext').mockResolvedValueOnce(ok({ ...context, version: 1 }))
    await store.patchContext(0, [
      { kind: 'add', category: 'background', text: 'New context', source: { kind: 'manual' } }
    ])
    pending.resolve(ok(context))
    await reading
    expect(store.getState().context).toEqual({ kind: 'ready', value: { ...context, version: 1 } })
  })
  it('updates two independent windows from authenticated reads and restores a remote turn', async () => {
    const fixture = createAssistantFixture()
    const first = createProjectAssistantStore(fixture.bridge)
    const second = createProjectAssistantStore(fixture.bridge)
    stores.push(first, second)
    await Promise.all([first.start(), second.start()])
    await Promise.all([first.selectProject(project.id), second.selectProject(project.id)])
    await Promise.all([
      first.selectConversation(conversation.id),
      second.selectConversation(conversation.id)
    ])
    vi.spyOn(fixture.bridge, 'getContext').mockResolvedValue(ok({ ...context, version: 1 }))
    vi.spyOn(fixture.bridge, 'listMessages').mockResolvedValue(
      ok({ items: [message], nextCursor: null })
    )
    fixture.emitProject(ok({ projectId: project.id, sequence: 1, kind: 'context' }))
    fixture.emitProject(ok({ projectId: project.id, sequence: 2, kind: 'turn' }))
    await vi.waitFor(() => {
      expect(first.getState().context).toEqual(second.getState().context)
      expect(first.getState().turn?.turn.id).toBe(turn.id)
      expect(second.getState().turn?.turn.id).toBe(turn.id)
    })
    fixture.emitSession({ kind: 'signed-out' })
    expect(first.getState().projectId).toBeNull()
    expect(second.getState().turn).toBeNull()
    expect(fixture.projectListeners.size + fixture.turnListeners.size).toBe(0)
  })

  it('deduplicates checkpoints, ignores old attempts, and reconnects without submitting', async () => {
    const { bridge, store, emitTurn } = await setup()
    const submit = vi.spyOn(bridge, 'submitTurn')
    const watch = vi.spyOn(bridge, 'watchTurn')
    await store.submit({
      conversationId: conversation.id,
      requestId: createBrowserUuid(),
      text: 'Question',
      mode: { kind: 'chat' }
    })
    const event = TurnEventSchema.parse({
      contractVersion: 1,
      turnId: turn.id,
      attemptId: turn.attempt.id,
      sequence: 1,
      event: {
        kind: 'checkpoint',
        text: 'Partial answer',
        parts: [
          { kind: 'reasoning', id: 'thought', text: 'Consider the request.' },
          { kind: 'text', id: 'answer', text: 'Partial answer' }
        ],
        state: { kind: 'extracting' }
      }
    })
    emitTurn(ok(event))
    emitTurn(
      ok({
        ...event,
        event: {
          ...event.event,
          kind: 'checkpoint',
          text: 'Duplicate',
          state: { kind: 'extracting' }
        }
      })
    )
    expect(store.getState().turn?.text).toBe('Partial answer')
    expect(store.getState().turn?.parts).toEqual(
      event.event.kind === 'checkpoint' ? event.event.parts : undefined
    )
    emitTurn(
      ok(
        TurnEventSchema.parse({
          ...event,
          attemptId: '70000000-0000-4000-8000-000000000002',
          sequence: 2,
          event: { kind: 'checkpoint', text: 'Wrong attempt', state: { kind: 'extracting' } }
        })
      )
    )
    expect(store.getState().turn?.text).toBe('Partial answer')
    await store.reconnect()
    expect(submit).toHaveBeenCalledOnce()
    expect(watch).toHaveBeenLastCalledWith(
      { turnId: turn.id, after: { turnId: turn.id, sequence: 2 } },
      expect.any(Function)
    )
    expect(store.getState().turn?.text).toBe('Partial answer')
    expect(store.getState().turn?.parts).toEqual(
      event.event.kind === 'checkpoint' ? event.event.parts : undefined
    )
  })
  it('retains committed context receipt when the answer later fails', async () => {
    const { store, emitTurn } = await setup()
    await store.submit({
      conversationId: conversation.id,
      requestId: createBrowserUuid(),
      text: 'Remember this',
      mode: { kind: 'chat' }
    })
    emitTurn(
      ok(
        TurnEventSchema.parse({
          contractVersion: 1,
          turnId: turn.id,
          attemptId: turn.attempt.id,
          sequence: 1,
          event: { kind: 'context-saved', version: 1 }
        })
      )
    )
    emitTurn(
      ok(
        TurnEventSchema.parse({
          contractVersion: 1,
          turnId: turn.id,
          attemptId: turn.attempt.id,
          sequence: 2,
          event: {
            kind: 'state',
            state: {
              kind: 'failed',
              error: { code: 'model-failed', message: 'Model unavailable', retryable: true }
            }
          }
        })
      )
    )
    expect(store.getState().turn?.savedContextVersion).toBe(1)
    expect(store.getState().turn?.turn.attempt.state.kind).toBe('failed')
  })
  it('never reports a context save before a successful server receipt', async () => {
    const { bridge, store } = await setup()
    const save = vi.spyOn(bridge, 'patchContext').mockResolvedValueOnce({
      kind: 'error',
      error: { code: 'version-conflict', message: 'Changed', retryable: false, currentVersion: 1 }
    })
    expect(
      await store.patchContext(0, [
        { kind: 'add', category: 'constraint', text: 'Small budget', source: { kind: 'manual' } }
      ])
    ).toBe(false)
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ expectedVersion: 0 }))
    expect(store.getState().context).toEqual({ kind: 'ready', value: context })
    expect(store.getState().actionError?.code).toBe('version-conflict')
  })
  it('sends cancellation for the current attempt and blocks double submissions', async () => {
    const { bridge, store } = await setup()
    const pending = deferred<Result<typeof turn>>()
    const submit = vi.spyOn(bridge, 'submitTurn').mockReturnValueOnce(pending.promise)
    const input = {
      conversationId: conversation.id,
      requestId: createBrowserUuid(),
      text: 'Question',
      mode: { kind: 'chat' } as const
    }
    const first = store.submit(input)
    expect(await store.submit(input)).toBe(false)
    pending.resolve(ok(turn))
    await first
    expect(submit).toHaveBeenCalledOnce()
    const cancel = vi.spyOn(bridge, 'cancelTurn')
    await store.cancel()
    expect(cancel).toHaveBeenCalledWith(
      expect.objectContaining({ expectedAttemptId: turn.attempt.id, turnId: turn.id })
    )
  })
  it('reloads notifications once and never copies their payload into formal context', async () => {
    const { bridge, store, emitProject } = await setup()
    const load = vi
      .spyOn(bridge, 'getContext')
      .mockResolvedValue(ok(ContextVersionSchema.parse({ ...context, version: 1 })))
    emitProject(ok({ projectId: project.id, sequence: 1, kind: 'context' }))
    emitProject(ok({ projectId: project.id, sequence: 1, kind: 'context' }))
    await vi.waitFor(() =>
      expect(store.getState().context).toEqual({ kind: 'ready', value: { ...context, version: 1 } })
    )
    expect(load).toHaveBeenCalledOnce()
  })
})
