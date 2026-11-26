import { useDroppable } from '@dnd-kit/core'
import { SidebarProjectsListSlot } from '../sidebar/SidebarBotsSplit'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantWorkspaces } from './AssistantWorkspaces'
import { useAssistantState, useProjectAssistantContext } from './ProjectAssistantProvider'

export function ProjectAssistantNavigation({ botsShown }: { botsShown: boolean }) {
  const { setNodeRef } = useDroppable({ id: 'assistant-workspaces', disabled: !botsShown })
  const store = useProjectAssistantContext()
  return (
    <SidebarProjectsListSlot ref={setNodeRef} botsShown={botsShown}>
      {store ? <NavigationContent store={store} /> : null}
    </SidebarProjectsListSlot>
  )
}

function NavigationContent({ store }: { store: ProjectAssistantStore }) {
  const state = useAssistantState(store)
  if (state.session.kind !== 'ready' || state.session.value.kind !== 'signed-in') {
    return null
  }
  return <AssistantWorkspaces key={state.session.value.subject} store={store} state={state} />
}
