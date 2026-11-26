import { describe, expect, it } from 'vitest'
import { UiUpdate } from '../../../shared/rpc-contract/client-ui/client-ui-params'
import { buildActiveViewPersistPatch } from '../app-shell/startup/active-view-persist'

describe('buildActiveViewPersistPatch', () => {
  it('keeps the project assistant local for mixed-version hosts', () => {
    expect(
      buildActiveViewPersistPatch({ activeView: 'project-assistant', persistedUIReady: true })
    ).toEqual({})
  })

  it('does not overwrite persisted UI before startup hydration completes', () => {
    expect(
      buildActiveViewPersistPatch({ activeView: 'terminal', persistedUIReady: false })
    ).toEqual({})
  })

  it('checkpoints the latest view after startup hydration completes', () => {
    expect(buildActiveViewPersistPatch({ activeView: 'tasks', persistedUIReady: true })).toEqual({
      activeView: 'tasks'
    })
  })
})

describe('local project assistant and mixed-version UI updates', () => {
  it('retains layout changes if a peer sends an unknown active view', () => {
    expect(UiUpdate.parse({ activeView: 'project-assistant', sidebarWidth: 333 })).toEqual({
      sidebarWidth: 333
    })
  })

  it('publishes only existing views while retaining unrelated layout updates', () => {
    expect(
      UiUpdate.parse({
        ...buildActiveViewPersistPatch({ activeView: 'project-assistant', persistedUIReady: true }),
        sidebarWidth: 333
      })
    ).toEqual({ sidebarWidth: 333 })
    expect(
      UiUpdate.parse(buildActiveViewPersistPatch({ activeView: 'tasks', persistedUIReady: true }))
    ).toEqual({ activeView: 'tasks' })
  })
})
