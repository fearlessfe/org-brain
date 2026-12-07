// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createProjectAssistantStore, type ProjectAssistantStore } from './project-assistant-store'
import {
  conversation,
  createAssistantFixture,
  deferred,
  ok,
  otherProject,
  project,
  message,
  otherSubject
} from './assistant.test-fixture'
import {
  ConversationSchema,
  PageCursorSchema,
  SessionSchema,
  type OperationOutput,
  type Result
} from '@orca-cloud/project-assistant-contract'

let store: ProjectAssistantStore | undefined
afterEach(() => {
  store?.dispose()
  localStorage.clear()
})

it('opens General automatically in the most recently updated workspace', async () => {
  const { bridge } = createAssistantFixture()
  const general = ConversationSchema.parse({
    ...conversation,
    id: '30000000-0000-4000-8000-000000000003',
    title: 'General'
  })
  const agent = ConversationSchema.parse({
    ...conversation,
    id: '30000000-0000-4000-8000-000000000002',
    title: 'Workspace agent',
    resourceId: `project-assistant:workspace-agent:${project.id}`
  })
  vi.spyOn(bridge, 'listConversations').mockResolvedValue(
    ok({
      items: [agent, conversation, general],
      nextCursor: null
    })
  )
  vi.spyOn(bridge, 'listProjects').mockResolvedValue(
    ok({
      items: [otherProject, { ...project, updatedAt: '2026-11-13T00:00:00Z' }],
      nextCursor: null
    })
  )
  store = createProjectAssistantStore(bridge)
  await store.start()
  await vi.waitFor(() => {
    expect(store?.getState().projectId).toBe(project.id)
    expect(store?.getState().conversationId).toBe(general.id)
  })
})

it('restores a room from a later catalog page and keeps the selection scoped to its account', async () => {
  const { bridge, emitSession } = createAssistantFixture()
  const general = ConversationSchema.parse({
    ...conversation,
    id: '30000000-0000-4000-8000-000000000003',
    title: 'General'
  })
  const projects = vi.spyOn(bridge, 'listProjects').mockImplementation(async ({ cursor }) =>
    ok({
      items: cursor ? [project] : [{ ...otherProject, updatedAt: '2026-11-13T00:00:00Z' }],
      nextCursor: cursor ? null : PageCursorSchema.parse('more-projects')
    })
  )
  vi.spyOn(bridge, 'listConversations').mockImplementation(async ({ projectId, cursor }) =>
    ok({
      items: projectId !== project.id ? [] : cursor ? [conversation] : [general],
      nextCursor: projectId === project.id && !cursor ? PageCursorSchema.parse('more-rooms') : null
    })
  )
  vi.spyOn(bridge, 'listMessages').mockImplementation(async ({ conversationId }) =>
    ok({ items: conversationId === conversation.id ? [message] : [], nextCursor: null })
  )
  store = createProjectAssistantStore(bridge)
  await store.start()
  await vi.waitFor(() => expect(store?.getState().projectId).toBe(otherProject.id))
  await store.selectProject(project.id)
  await store.loadConversations(true)
  await store.selectConversation(conversation.id)
  store.dispose()
  store = createProjectAssistantStore(bridge)
  await store.start()
  await vi.waitFor(() => {
    expect(store?.getState().projectId).toBe(project.id)
    expect(store?.getState().conversationId).toBe(conversation.id)
    expect(store?.getState().messages).toMatchObject({ kind: 'ready', value: { items: [message] } })
  })
  expect(projects).toHaveBeenCalledWith(expect.objectContaining({ cursor: 'more-projects' }))
  emitSession(
    SessionSchema.parse({
      kind: 'signed-in',
      subject: otherSubject,
      email: 'other@example.test'
    })
  )
  await vi.waitFor(() => {
    expect(store?.getState().projectId).toBe(otherProject.id)
    expect(store?.getState().conversationId).toBeNull()
  })
})

it('opens the initial discussion after creating a workspace without a second create request', async () => {
  const { bridge } = createAssistantFixture()
  const create = vi.spyOn(bridge, 'createConversation')
  store = createProjectAssistantStore(bridge)
  await store.start()
  await store.createWorkspace('My workspace')
  await vi.waitFor(() => expect(store?.getState().conversationId).toBe(conversation.id))
  expect(store.getState().messages.kind).toBe('ready')
  expect(create).not.toHaveBeenCalled()
})

it('does not open a late initial room after switching workspaces', async () => {
  const { bridge } = createAssistantFixture()
  const pending = deferred<Result<OperationOutput<'listConversations'>>>()
  const listConversations = vi
    .spyOn(bridge, 'listConversations')
    .mockReturnValueOnce(pending.promise)
  store = createProjectAssistantStore(bridge)
  await store.start()
  const selecting = store.selectProject(project.id)
  await vi.waitFor(() => {
    expect(listConversations).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: project.id })
    )
  })
  const selectingOther = store.selectProject(otherProject.id)
  pending.resolve(ok({ items: [conversation], nextCursor: null }))
  await Promise.all([selecting, selectingOther])
  expect(store.getState().projectId).toBe(otherProject.id)
  expect(store.getState().conversationId).toBeNull()
})
