import { afterEach, describe, expect, it } from 'vitest'
import { createUIStore, makePersistedUI } from './ui/ui-slice-test-harness'
import { setWorktreeNavViewActivator } from './ui/workspace-navigation-history'

afterEach(() => setWorktreeNavViewActivator(null))

describe('project assistant navigation', () => {
  it('opens without a repository and preserves its original return page', () => {
    const store = createUIStore()
    expect(store.getState().repos).toEqual([])
    store.getState().openProjectAssistantPage()
    store.getState().openProjectAssistantPage()
    expect(store.getState().activeView).toBe('project-assistant')
    expect(store.getState().worktreeNavHistory).toEqual(['project-assistant'])
    store.getState().openSettingsPage()
    store.getState().closeSettingsPage()
    expect(store.getState().activeView).toBe('project-assistant')
    store.getState().closeProjectAssistantPage()
    expect(store.getState().activeView).toBe('terminal')
  })

  it.each(['folder-workspace', 'ssh-workspace'])(
    'preserves %s selection across host synchronization',
    (activeWorktreeId) => {
      const store = createUIStore()
      store.setState({ activeWorktreeId, activeRepoId: 'repo-1' })
      store.getState().openProjectAssistantPage()
      store
        .getState()
        .hydratePersistedUI(makePersistedUI({ activeView: 'tasks', sidebarWidth: 350 }), 'sync')
      expect(store.getState().activeView).toBe('project-assistant')
      expect(store.getState().sidebarWidth).toBe(350)
      store.getState().closeProjectAssistantPage()
      expect(store.getState().activeWorktreeId).toBe(activeWorktreeId)
      expect(store.getState().activeRepoId).toBe('repo-1')
    }
  )

  it('supports back and forward between the assistant and other pages', () => {
    const store = createUIStore()
    setWorktreeNavViewActivator((entry) => {
      if (typeof entry === 'string') {
        store.getState().setActiveView(entry)
      }
    })
    store.getState().openTaskPage()
    store.getState().openProjectAssistantPage()
    store.getState().openAutomationsPage()
    store.getState().goBackWorktree()
    expect(store.getState().activeView).toBe('project-assistant')
    store.getState().goBackWorktree()
    expect(store.getState().activeView).toBe('tasks')
    store.getState().goForwardWorktree()
    expect(store.getState().activeView).toBe('project-assistant')
  })
})
