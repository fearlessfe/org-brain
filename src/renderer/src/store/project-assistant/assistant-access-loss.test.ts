import type { ContributionRow } from '@orca-cloud/project-assistant-contract'
import { afterEach, expect, it, vi } from 'vitest'
import { createProjectAssistantStore, type ProjectAssistantStore } from './project-assistant-store'
import {
  createAssistantFixture,
  deferred,
  ok,
  project,
  otherProject,
  conversation,
  message,
  planVersion
} from './assistant.test-fixture'

const stores: ProjectAssistantStore[] = []
afterEach(() => {
  stores.splice(0).forEach((store) => store.dispose())
})
const denied = {
  kind: 'error',
  error: { code: 'not-found', message: 'Project unavailable', retryable: false }
} as const

it('clears loaded project data and fences late reads after an authenticated context read proves access is lost', async () => {
  const fixture = createAssistantFixture()
  const store = createProjectAssistantStore(fixture.bridge)
  stores.push(store)
  await store.start()
  await store.selectProject(project.id)
  await store.selectConversation(conversation.id)
  await store.loadPlanVersion(planVersion.planId, 1)
  const pending = deferred<Awaited<ReturnType<typeof fixture.bridge.getPlanVersion>>>()
  vi.spyOn(fixture.bridge, 'getPlanVersion').mockReturnValue(pending.promise)
  const reading = store.loadPlanVersion(planVersion.planId, 1)
  vi.spyOn(fixture.bridge, 'getContext').mockResolvedValue(denied)
  fixture.emitProject(denied)
  await vi.waitFor(() => expect(store.getState().projectId).toBeNull())
  pending.resolve(ok(planVersion))
  await reading
  expect(store.getState()).toMatchObject({
    session: { kind: 'ready', value: { kind: 'signed-in' } },
    selectedProject: null,
    conversationId: null,
    context: { kind: 'idle' },
    messages: { kind: 'idle' },
    plans: { kind: 'idle' },
    planVersion: { kind: 'idle' },
    source: { kind: 'idle' },
    snapshot: { kind: 'idle' },
    turn: null,
    projects: { kind: 'ready', value: { items: [otherProject] } },
    actionError: denied.error
  })
  expect(fixture.projectListeners.size).toBe(0)
  expect(fixture.turnListeners.size).toBe(0)
})

it('retains the selected project if only the notification route is unavailable on an older server', async () => {
  const fixture = createAssistantFixture()
  const store = createProjectAssistantStore(fixture.bridge)
  stores.push(store)
  await store.start()
  await store.selectProject(project.id)
  const read = vi.spyOn(fixture.bridge, 'getContext')
  fixture.emitProject(denied)
  await vi.waitFor(() => expect(read).toHaveResolved())
  expect(store.getState().projectId).toBe(project.id)
  expect(store.getState().context.kind).toBe('ready')
})

it('drops previously loaded contribution evidence omitted by a fresh complete page', async () => {
  const fixture = createAssistantFixture()
  const store = createProjectAssistantStore(fixture.bridge)
  stores.push(store)
  await store.start()
  await store.selectProject(project.id)
  await store.loadPlanVersion(planVersion.planId, 1)
  const visible: ContributionRow = {
    id: '51000000-0000-4000-8000-000000000001',
    position: 1,
    revision: 1,
    version: 1,
    subject: project.owner,
    evaluator: project.owner,
    self: true,
    source: { kind: 'work', revision: 1 },
    dimension: 'decision',
    status: 'published',
    grade: 'meets',
    reason: 'Approved criteria',
    at: message.createdAt
  }
  const removed: ContributionRow = {
    ...visible,
    id: '51000000-0000-4000-8000-000000000002',
    position: 2,
    source: { kind: 'message', messageId: message.id },
    reason: 'Withdrawn source'
  }
  const page = {
    roomId: conversation.id,
    members: [project.owner],
    owner: project.owner,
    reviewer: project.owner,
    executor: project.owner,
    automatedSubmissions: [],
    summary: [],
    nextBefore: null
  }
  const read = vi.spyOn(fixture.bridge, 'getContributionReview')
  read.mockResolvedValue(ok({ ...page, reviews: [removed, visible] }))
  await store.loadReviews()
  read.mockResolvedValue(ok({ ...page, reviews: [visible] }))
  await store.loadReviews()
  const result = store.getState().contributionReview
  expect(result.kind === 'ready' && result.value.reviews.map((item) => item.id)).toEqual([
    '51000000-0000-4000-8000-000000000001'
  ])
})

it.each(['open', 'pending'])(
  'removes the %s source and its plan evidence when room access is lost',
  async (status) => {
    const { bridge } = createAssistantFixture()
    const store = createProjectAssistantStore(bridge)
    stores.push(store)
    await store.start()
    await store.selectProject(project.id)
    await store.selectConversation(conversation.id)
    await store.loadPlanVersion(planVersion.planId, 1)
    store.setOpenInspection({ planId: planVersion.planId, submission: 1 })
    store.setInspectionDraft('inspection', [
      { criterion: 'Private acceptance check', passed: true, note: '' }
    ])
    const pending = deferred<Awaited<ReturnType<typeof bridge.getMessage>>>()
    bridge.getMessage = () => pending.promise
    const reading = store.showSource({ kind: 'message', messageId: message.id })
    if (status === 'open') {
      pending.resolve(ok(message))
      await reading
      expect(store.getState().source).toEqual({ kind: 'ready', value: message })
    }
    const revoked = {
      kind: 'error',
      error: { code: 'room-access-revoked', message: 'Room access revoked', retryable: false }
    } as const
    bridge.listMessages = async () => revoked
    await store.loadMessages()
    if (status === 'pending') {
      pending.resolve(ok(message))
      await reading
    }
    expect(store.getState()).toMatchObject({
      projectId: project.id,
      roomAccessRevision: 1,
      messages: revoked,
      source: { kind: 'idle' },
      planSelection: null,
      planVersion: { kind: 'idle' },
      openInspection: null
    })
    expect(store.getState().inspectionDrafts).toEqual({})
  }
)
