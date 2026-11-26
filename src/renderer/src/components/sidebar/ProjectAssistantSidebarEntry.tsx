import { MessageSquareText } from 'lucide-react'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { Button } from '@/components/ui/button'

export function ProjectAssistantSidebarEntry() {
  const openProjectAssistantPage = useAppStore((state) => state.openProjectAssistantPage)
  const active = useAppStore((state) => state.activeView === 'project-assistant')
  if (!window.api.projectAssistant) {
    return null
  }
  return (
    <Button
      variant={active ? 'secondary' : 'ghost'}
      size="sm"
      className="w-full justify-start"
      aria-current={active ? 'page' : undefined}
      onClick={openProjectAssistantPage}
    >
      <MessageSquareText />
      {translate('projectAssistant.title', 'Workspaces')}
    </Button>
  )
}
