import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantWorkspaces } from './AssistantWorkspaces'
import { useAssistantState, useProjectAssistantContext } from './ProjectAssistantProvider'

export function ProjectAssistantNavigation() {
  const store = useProjectAssistantContext()
  return store ? <NavigationContent store={store} /> : null
}

function NavigationContent({ store }: { store: ProjectAssistantStore }) {
  const state = useAssistantState(store)
  if (state.session.kind !== 'ready' || state.session.value.kind !== 'signed-in') {
    return null
  }
  return <AssistantWorkspaces key={state.session.value.subject} store={store} state={state} />
}
