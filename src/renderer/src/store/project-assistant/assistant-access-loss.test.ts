import { afterEach, expect, it, vi } from 'vitest'
import { createProjectAssistantStore, type ProjectAssistantStore } from './project-assistant-store'
import {
  createAssistantFixture,
  deferred,
  ok,
  project,
  otherProject,
  conversation,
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
