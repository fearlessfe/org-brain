import { ArrowLeft, BookOpen, Inbox, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import { AssistantError } from './AssistantFeedback'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { useTranslate } from '@/i18n/use-translate'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'

type Props = { store: ProjectAssistantStore; state: AssistantState }

export function WorkspaceLinks({ store, state }: Props) {
  const t = useTranslate()
  if (state.workCapabilities.kind === 'error' && state.workCapabilities.error.retryable) {
    return (
      <AssistantError
        error={state.workCapabilities.error}
        retry={() => void store.probeWorkCapabilities()}
      />
    )
  }
  if (state.workCapabilities.kind !== 'ready') {
    return null
  }
  const features = state.workCapabilities.value
  const destinations = [
    {
      id: 'work',
      enabled: features.personalWork,
      icon: Inbox,
      label: t('projectAssistant.myWork', 'My work')
    },
    {
      id: 'memory',
      enabled: features.visibleMemory,
      icon: BookOpen,
      label: t('projectAssistant.organizationMemory', 'Organization memory')
    }
  ] as const
  return (
    <nav className="space-y-1">
      {destinations.map(({ id, enabled, icon: Icon, label }) => {
        const current = state.workspacePage === id
        return (
          enabled && (
            <Button
              key={id}
              type="button"
              variant={current ? 'secondary' : 'ghost-inset'}
              size="sm"
              className="w-full justify-start"
              data-current={current || undefined}
              aria-current={current ? 'page' : undefined}
              onClick={() => store.showWorkspacePage(id)}
            >
              <Icon />
              <span className="truncate">{label}</span>
              {id === 'work' && state.workRisk && (
                <TriangleAlert aria-label={t('projectAssistant.workRisk', 'Work risk flagged')} />
              )}
              {id === 'work' && state.workCount !== null && state.workCount > 0 && (
                <Badge variant="secondary" className="ml-auto">
                  {state.workCount}
                </Badge>
              )}
            </Button>
          )
        )
      })}
    </nav>
  )
}

export function WorkspacePageHeader({ store, state, account }: Props & { account: ReactNode }) {
  const t = useTranslate()
  if (state.workspacePage === 'project') {
    return null
  }
  return (
    <div className="flex items-center justify-between gap-2 border-b border-border pb-1">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => store.showWorkspacePage('project')}
      >
        <ArrowLeft />
        {t('projectAssistant.returnToWorkspace', 'Back to workspace')}
      </Button>
      {account}
    </div>
  )
}
