import { afterEach, expect, it, vi } from 'vitest'
import { createProjectAssistantStore, type ProjectAssistantStore } from './project-assistant-store'
import {
  conversation,
  createAssistantFixture,
  deferred,
  ok,
  otherProject,
  project
} from './assistant.test-fixture'
import {
  ConversationSchema,
  type OperationOutput,
  type Result
} from '@orca-cloud/project-assistant-contract'

let store: ProjectAssistantStore | undefined
afterEach(() => store?.dispose())

it('opens the reserved agent before General and ignores an ordinary room with the same name', async () => {
  const { bridge } = createAssistantFixture()
  const agent = ConversationSchema.parse({
    ...conversation,
    id: '30000000-0000-4000-8000-000000000002',
    title: 'Workspace agent',
    resourceId: `project-assistant:workspace-agent:${project.id}`
  })
  vi.spyOn(bridge, 'listConversations').mockResolvedValue(
    ok({
      items: [{ ...conversation, title: 'Workspace agent' }, agent],
      nextCursor: null
    })
  )
  store = createProjectAssistantStore(bridge)
  await store.start()
  await store.selectProject(project.id)
  await vi.waitFor(() => expect(store?.getState().conversationId).toBe(agent.id))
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
  vi.spyOn(bridge, 'listConversations').mockReturnValueOnce(pending.promise)
  store = createProjectAssistantStore(bridge)
  await store.start()
  const selecting = store.selectProject(project.id)
  await store.selectProject(otherProject.id)
  pending.resolve(ok({ items: [conversation], nextCursor: null }))
  await selecting
  expect(store.getState().projectId).toBe(otherProject.id)
  expect(store.getState().conversationId).toBeNull()
})
