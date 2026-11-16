// @vitest-environment happy-dom
import { useSyncExternalStore } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  createAssistantFixture,
  ok,
  project
} from '@/store/project-assistant/assistant.test-fixture'
import {
  createProjectAssistantStore,
  type ProjectAssistantStore
} from '@/store/project-assistant/project-assistant-store'
import { AssistantWorkspaces } from './AssistantWorkspaces'

let store: ProjectAssistantStore | undefined

afterEach(() => {
  cleanup()
  store?.dispose()
  localStorage.clear()
  vi.restoreAllMocks()
})

function Navigation({ store }: { store: ProjectAssistantStore }) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  return (
    <TooltipProvider>
      <AssistantWorkspaces store={store} state={state} />
    </TooltipProvider>
  )
}

it('creates the first workspace from the sidebar plus without needing a selection', async () => {
  const { bridge } = createAssistantFixture()
  vi.spyOn(bridge, 'listProjects').mockResolvedValueOnce(ok({ items: [], nextCursor: null }))
  const create = vi.spyOn(bridge, 'createProject')
  store = createProjectAssistantStore(bridge)
  await store.start()
  render(<Navigation store={store} />)

  const plus = screen.getByRole('button', { name: 'New workspace' })
  expect(plus.hasAttribute('disabled')).toBe(false)
  expect(screen.queryByRole('button', { name: 'New room' })).toBeNull()
  fireEvent.click(plus)
  const input = screen.getByLabelText('Workspace name', { exact: true })
  expect(document.activeElement).toBe(input)
  fireEvent.change(input, { target: { value: project.name } })
  fireEvent.click(screen.getByRole('button', { name: 'Create' }))

  await waitFor(() => {
    expect(screen.queryByLabelText('Workspace name', { exact: true })).toBeNull()
    expect(screen.getByRole('button', { name: 'Switch workspace' }).textContent).toBe(project.name)
  })
  expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: project.name }))
})

it('keeps workspace and room creation separate and restores focus when dismissed', async () => {
  const { bridge } = createAssistantFixture()
  store = createProjectAssistantStore(bridge)
  await store.start()
  render(<Navigation store={store} />)
  await waitFor(() => expect(screen.getByRole('button', { name: 'New room' })).toBeDefined())

  const workspacePlus = screen.getByRole('button', { name: 'New workspace' })
  fireEvent.click(workspacePlus)
  const workspaceName = screen.getByLabelText('Workspace name', { exact: true })
  expect(screen.queryByLabelText('Room name')).toBeNull()
  fireEvent.keyDown(workspaceName, { key: 'Escape' })
  expect(screen.queryByLabelText('Workspace name', { exact: true })).toBeNull()
  expect(document.activeElement).toBe(workspacePlus)

  const roomPlus = screen.getByRole('button', { name: 'New room' })
  fireEvent.click(roomPlus)
  const roomName = screen.getByLabelText('Room name', { exact: true })
  expect(screen.queryByLabelText('Workspace name', { exact: true })).toBeNull()
  fireEvent.keyDown(roomName, { key: 'Escape' })
  expect(screen.queryByLabelText('Room name', { exact: true })).toBeNull()
  expect(document.activeElement).toBe(roomPlus)
})
