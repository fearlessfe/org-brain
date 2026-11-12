import type { PersistedUIState } from '../../../shared/persisted-ui-state-types'
import type { TopLevelView } from '../../../shared/ui-chrome-types'

type ActiveViewPersistState = {
  activeView: TopLevelView
  persistedUIReady: boolean
}

export function buildActiveViewPersistPatch(
  state: ActiveViewPersistState
): Partial<PersistedUIState> {
  // Why: unloading during startup must not overwrite the saved view with the
  // renderer default before persisted UI hydration finishes.
  // This local page is deliberately absent from the RPC enum used by older peers.
  return state.persistedUIReady && state.activeView !== 'project-assistant'
    ? { activeView: state.activeView }
    : {}
}
