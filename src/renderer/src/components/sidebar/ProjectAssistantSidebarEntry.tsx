import { MessageSquareText } from 'lucide-react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  sidebarPageButtonClassName,
  SIDEBAR_NAV_DIMMED_ICON_CLASS_NAME
} from './chrome/sidebar-nav-controls'

export function ProjectAssistantSidebarEntry() {
  const t = useTranslate()
  const openProjectAssistantPage = useAppStore((state) => state.openProjectAssistantPage)
  const active = useAppStore((state) => state.activeView === 'project-assistant')
  if (!window.api.projectAssistant) {
    return null
  }
  return (
    <button
      type="button"
      className={sidebarPageButtonClassName(active)}
      aria-current={active ? 'page' : undefined}
      onClick={openProjectAssistantPage}
    >
      <MessageSquareText
        className={cn('size-4 shrink-0', !active && SIDEBAR_NAV_DIMMED_ICON_CLASS_NAME)}
        strokeWidth={active ? 2.25 : 1.75}
      />
      {t('projectAssistant.title', 'Workspaces')}
    </button>
  )
}
