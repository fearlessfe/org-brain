import React from 'react'
import { Blocks, BookOpen, CalendarClock, Files, List, Smartphone } from 'lucide-react'
import type { Translate } from '@/i18n/use-translate'
import type { AppRailDestinationId } from './app-rail-layout'

export function railDestinationLabel(t: Translate, id: AppRailDestinationId): string {
  switch (id) {
    case 'tasks':
      return t('auto.components.sidebar.SidebarNav.fee535205b', 'Tasks')
    case 'automations':
      return t('auto.components.sidebar.SidebarNav.f323383e9a', 'Automations')
    case 'artifacts':
      return t('auto.components.sidebar.SidebarNav.artifacts', 'Artifacts')
    case 'skills':
      return t('auto.components.sidebar.SidebarNav.skills', 'Skills')
    case 'plugins':
      return t('auto.components.settings.PluginsSettingsSection.title', 'Plugins')
    case 'mobile':
      return t('auto.components.sidebar.SidebarNav.1b5c41caee', 'Orca Mobile')
  }
}

export function railDestinationIcon(
  id: AppRailDestinationId,
  size: number,
  strokeWidth?: number,
  className?: string
): React.ReactNode {
  const props = { size, strokeWidth, className, 'aria-hidden': true }
  switch (id) {
    case 'tasks':
      return <List {...props} />
    case 'automations':
      return <CalendarClock {...props} />
    case 'artifacts':
      return <Files {...props} />
    case 'skills':
      return <BookOpen {...props} />
    case 'plugins':
      return <Blocks {...props} />
    case 'mobile':
      return <Smartphone {...props} />
  }
}
