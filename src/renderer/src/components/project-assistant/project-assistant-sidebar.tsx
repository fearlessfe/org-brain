import React from 'react'
import { selectAppRailVisible } from '@/components/app-rail/app-rail-layout'
import { SidebarSettingsHelpMenu } from '@/components/sidebar/chrome/SidebarSettingsHelpMenu'
import WorkspaceSidebarToolbar from '@/components/sidebar/chrome/SidebarToolbar'
import { useAppStore } from '@/store'

type SidebarToolbarProps = React.ComponentProps<typeof WorkspaceSidebarToolbar>

export function useProjectAssistantSidebar(): {
  sidebarBody: 'workspaces' | 'agents' | 'project-assistant'
  assistantActive: boolean
  SidebarToolbar: React.ComponentType<SidebarToolbarProps>
} {
  const sidebarBody = useAppStore((s) =>
    s.activeView === 'project-assistant' ? 'project-assistant' : (s.sidebarBody ?? 'workspaces')
  )
  const assistantActive = sidebarBody === 'project-assistant'
  const SidebarToolbar = assistantActive ? ProjectAssistantSidebarToolbar : WorkspaceSidebarToolbar
  return { sidebarBody, assistantActive, SidebarToolbar }
}

const ProjectAssistantSidebarToolbar = React.memo(function ProjectAssistantSidebarToolbar(
  _props: SidebarToolbarProps
) {
  const appRailVisible = useAppStore(selectAppRailVisible)
  if (appRailVisible) {
    return null
  }
  return (
    <div className="mt-auto shrink-0">
      <div className="flex items-center border-t border-worktree-sidebar-border px-2 py-1.5">
        <SidebarSettingsHelpMenu />
      </div>
    </div>
  )
})
