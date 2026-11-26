import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MessageSchema,
  PageCursorSchema,
  PlanIdSchema,
  PlanSchema
} from '@orca-cloud/project-assistant-contract'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { createProjectAssistantStore, type ProjectAssistantStore } from './project-assistant-store'
import {
  conversation,
  createAssistantFixture,
  deferred,
  message,
  ok,
  planVersion,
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
  return { ...fixture, store }
}
const earlierCursor = PageCursorSchema.parse('earlier-page')
const laterCursor = PageCursorSchema.parse('later-page')
const messages = Array.from({ length: 151 }, (_, index) =>
  MessageSchema.parse({ ...message, id: createBrowserUuid(), sequence: index + 1 })
)
const plan = PlanSchema.parse({
  id: planVersion.planId,
  projectId: project.id,
  title: 'Launch',
  currentVersion: 1,
  contextVersion: 0
})

describe('message refresh and turn recovery', () => {
  it('restores the active turn in one bounded latest request and retains loaded history on notifications', async () => {
    const { bridge, store, emitProject } = await setup()
    const list = vi
      .spyOn(bridge, 'listMessages')
      .mockResolvedValueOnce(ok({ items: messages.slice(130, 150), nextCursor: earlierCursor }))
    const cancel = vi.spyOn(bridge, 'cancelTurn')
    await store.selectConversation(conversation.id)
    await vi.waitFor(() => expect(store.getState().turn?.turn.id).toBe(turn.id))
    expect(list).toHaveBeenCalledExactlyOnceWith({
      conversationId: conversation.id,
      limit: 20,
      cursor: undefined,
      direction: 'latest'
    })
    await store.cancel()
    expect(cancel).toHaveBeenCalledWith(
      expect.objectContaining({ turnId: turn.id, expectedAttemptId: turn.attempt.id })
    )
    list.mockResolvedValueOnce(ok({ items: messages.slice(30, 130), nextCursor: laterCursor }))
    await store.loadMessages(true)
    expect(list).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: earlierCursor, direction: 'latest', limit: 100 })
    )
    list.mockResolvedValueOnce(ok({ items: messages.slice(131), nextCursor: earlierCursor }))
    emitProject(ok({ projectId: project.id, sequence: 1, kind: 'turn' }))
    await vi.waitFor(() =>
      expect(store.getState().messages).toEqual({
        kind: 'ready',
        value: { items: messages.slice(30), nextCursor: laterCursor }
      })
    )
    expect(list).toHaveBeenCalledTimes(3)
    expect(list).toHaveBeenLastCalledWith(
      expect.objectContaining({ direction: 'latest', limit: 20 })
    )
  })

  it('retains loaded messages when a refresh fails', async () => {
    const { bridge, store } = await setup()
    const page = { items: messages.slice(51), nextCursor: earlierCursor }
    vi.spyOn(bridge, 'listMessages')
      .mockResolvedValueOnce(ok(page))
      .mockResolvedValueOnce({
        kind: 'error',
        error: { code: 'service-unavailable', message: 'Offline', retryable: true }
      })
    await store.selectConversation(conversation.id)
    await store.loadMessages()
    expect(store.getState().messages).toEqual({ kind: 'ready', value: page })
    expect(store.getState().actionError?.code).toBe('service-unavailable')
  })

  it('keeps an offline gap recoverable through the refreshed earlier cursor', async () => {
    const { bridge, store } = await setup()
    const oldPage = { items: messages.slice(0, 10), nextCursor: null }
    vi.spyOn(bridge, 'listMessages')
      .mockResolvedValueOnce(ok(oldPage))
      .mockResolvedValueOnce(ok({ items: messages.slice(51), nextCursor: earlierCursor }))
      .mockResolvedValueOnce(ok({ items: messages.slice(0, 51), nextCursor: null }))
    await store.selectConversation(conversation.id)
    await store.loadMessages()
    const refreshed = store.getState().messages
    expect(refreshed.kind === 'ready' && refreshed.value.nextCursor).toBe(earlierCursor)
    await store.loadMessages(true)
    expect(store.getState().messages).toEqual({
      kind: 'ready',
      value: { items: messages, nextCursor: null }
    })
  })

  it('falls back once for older servers and does not mistake an early page for the latest turn', async () => {
    const { bridge, store, emitProject } = await setup()
    const list = vi
      .spyOn(bridge, 'listMessages')
      .mockResolvedValueOnce({
        kind: 'error',
        error: { code: 'invalid-input', message: 'Unknown direction', retryable: false }
      })
      .mockResolvedValueOnce(ok({ items: messages.slice(0, 100), nextCursor: laterCursor }))
    const readTurn = vi.spyOn(bridge, 'getTurn')
    await store.selectConversation(conversation.id)
    expect(store.getState().messageHistory).toBe('legacy')
    expect(list).toHaveBeenCalledTimes(2)
    expect(readTurn).not.toHaveBeenCalled()
    list.mockResolvedValueOnce(ok({ items: messages.slice(100), nextCursor: null }))
    await store.loadMessages(true)
    await vi.waitFor(() => expect(store.getState().turn?.turn.id).toBe(turn.id))
    expect(list).toHaveBeenLastCalledWith({
      conversationId: conversation.id,
      limit: 100,
      cursor: laterCursor
    })
    list.mockResolvedValueOnce(ok({ items: messages.slice(0, 100), nextCursor: laterCursor }))
    emitProject(ok({ projectId: project.id, sequence: 1, kind: 'turn' }))
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(4))
    const state = store.getState().messages
    expect(state.kind === 'ready' && state.value.items).toEqual(messages)
  })

  it('finishes an in-flight history page before coalescing notifications into one refresh', async () => {
    const { bridge, store, emitProject } = await setup()
    const pending = deferred<Awaited<ReturnType<typeof bridge.listMessages>>>()
    const list = vi
      .spyOn(bridge, 'listMessages')
      .mockResolvedValueOnce(ok({ items: messages.slice(50, 150), nextCursor: earlierCursor }))
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(ok({ items: messages.slice(51), nextCursor: earlierCursor }))
    await store.selectConversation(conversation.id)
    const loading = store.loadMessages(true)
    emitProject(ok({ projectId: project.id, sequence: 1, kind: 'turn' }))
    emitProject(ok({ projectId: project.id, sequence: 2, kind: 'turn' }))
    pending.resolve(ok({ items: messages.slice(0, 50), nextCursor: null }))
    await loading
    expect(list).toHaveBeenCalledTimes(3)
    expect(store.getState().messages).toEqual({
      kind: 'ready',
      value: { items: messages, nextCursor: null }
    })
  })
})

describe('plan notification selection', () => {
  it('removes the old document and version actions while a different plan is loading', async () => {
    const { bridge, store } = await setup()
    await store.loadPlanVersion(plan.id, 1)
    await store.loadPlanVersions(plan.id)
    const nextId = PlanIdSchema.parse(createBrowserUuid())
    const pendingVersion = deferred<Awaited<ReturnType<typeof bridge.getPlanVersion>>>()
    const pendingVersions = deferred<Awaited<ReturnType<typeof bridge.listPlanVersions>>>()
    vi.spyOn(bridge, 'getPlanVersion').mockReturnValue(pendingVersion.promise)
    vi.spyOn(bridge, 'listPlanVersions').mockReturnValue(pendingVersions.promise)
    const versions = store.loadPlanVersions(nextId)
    const detail = store.loadPlanVersion(nextId, 1)
    expect(store.getState().planVersion).toEqual({ kind: 'loading' })
    expect(store.getState().planVersions).toEqual({ kind: 'loading' })
    const next = { ...planVersion, planId: nextId }
    pendingVersions.resolve(ok({ items: [next], nextCursor: null }))
    pendingVersion.resolve(ok(next))
    await Promise.all([versions, detail])
    expect(store.getState().planVersion).toEqual({ kind: 'ready', value: next })
  })

  it('removes the old document while switching versions of the same plan', async () => {
    const { bridge, store } = await setup()
    await store.loadPlanVersion(plan.id, 1)
    const pending = deferred<Awaited<ReturnType<typeof bridge.getPlanVersion>>>()
    vi.spyOn(bridge, 'getPlanVersion').mockReturnValue(pending.promise)
    const loading = store.loadPlanVersion(plan.id, 2)
    expect(store.getState().planVersion).toEqual({ kind: 'loading' })
    pending.resolve(ok({ ...planVersion, version: 2 }))
    await loading
    expect(store.getState().planVersion).toEqual({
      kind: 'ready',
      value: { ...planVersion, version: 2 }
    })
  })

  it('refreshes an opened latest version and version list after a remote revision', async () => {
    const { bridge, store, emitProject } = await setup()
    vi.spyOn(bridge, 'listPlans').mockResolvedValue(
      ok({ items: [{ ...plan, currentVersion: 2 }], nextCursor: null })
    )
    const versions = vi
      .spyOn(bridge, 'listPlanVersions')
      .mockResolvedValue(
        ok({ items: [planVersion, { ...planVersion, version: 2 }], nextCursor: null })
      )
    const detail = vi
      .spyOn(bridge, 'getPlanVersion')
      .mockImplementation(async ({ version }) => ok({ ...planVersion, version }))
    await store.loadPlanVersion(plan.id, 1, true)
    emitProject(ok({ projectId: project.id, sequence: 1, kind: 'plan' }))
    await vi.waitFor(() =>
      expect(store.getState().planVersion).toEqual({
        kind: 'ready',
        value: { ...planVersion, version: 2 }
      })
    )
    expect(versions).toHaveBeenCalledOnce()
    expect(detail).toHaveBeenLastCalledWith({ planId: plan.id, version: 2 })
  })

  it('keeps an explicitly selected historical version while refreshing its available versions', async () => {
    const { bridge, store, emitProject } = await setup()
    vi.spyOn(bridge, 'listPlans').mockResolvedValue(
      ok({ items: [{ ...plan, currentVersion: 2 }], nextCursor: null })
    )
    const versions = vi.spyOn(bridge, 'listPlanVersions')
    const detail = vi.spyOn(bridge, 'getPlanVersion')
    await store.loadPlanVersion(plan.id, 1)
    emitProject(ok({ projectId: project.id, sequence: 1, kind: 'plan' }))
    await vi.waitFor(() => expect(versions).toHaveBeenCalledOnce())
    expect(detail).toHaveBeenCalledOnce()
    expect(store.getState().planVersion).toEqual({ kind: 'ready', value: planVersion })
    expect(store.getState().planSelection).toEqual({ planId: plan.id, version: 1 })
  })
})
