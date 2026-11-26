import { selectAppRailVisible } from '@/components/app-rail/app-rail-layout'
import { SidebarSettingsHelpMenu } from '@/components/sidebar/chrome/SidebarSettingsHelpMenu'
import WorkspaceSidebarToolbar from '@/components/sidebar/chrome/SidebarToolbar'
import { useAppStore } from '@/store'

export function useProjectAssistantSidebar() {
  const sidebarBody = useAppStore((s) =>
    s.activeView === 'project-assistant' ? 'project-assistant' : (s.sidebarBody ?? 'workspaces')
  )
  const assistantActive = sidebarBody === 'project-assistant'
  const SidebarToolbar = assistantActive ? ProjectAssistantSidebarToolbar : WorkspaceSidebarToolbar
  return { sidebarBody, assistantActive, SidebarToolbar }
}

function ProjectAssistantSidebarToolbar() {
  const appRailVisible = useAppStore(selectAppRailVisible)
  if (appRailVisible) {
    return null
  }
  return (
    <div className="flex shrink-0 items-center border-t border-worktree-sidebar-border px-2 py-1.5">
      <SidebarSettingsHelpMenu />
    </div>
  )
}
