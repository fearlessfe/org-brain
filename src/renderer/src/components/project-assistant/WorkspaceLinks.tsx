import { ArrowLeft, BookOpen, Inbox } from 'lucide-react'
import { useEffect, type ReactNode } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { useTranslate } from '@/i18n/use-translate'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'

type Props = { store: ProjectAssistantStore; state: AssistantState }

export function WorkspaceLinks({ store, state }: Props) {
  const t = useTranslate()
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
  const enabled =
    state.workCapabilities.kind === 'ready' && state.workCapabilities.value.personalWork
  useEffect(() => {
    let untouched = true
    const cancel = () => {
      untouched = false
    }
    window.addEventListener('pointerdown', cancel, true)
    window.addEventListener('keydown', cancel, true)
    const cleanup = () => {
      cancel()
      window.removeEventListener('pointerdown', cancel, true)
      window.removeEventListener('keydown', cancel, true)
    }
    void store
      .probeWorkCapabilities()
      .then(() => (untouched ? store.restoreWorkspacePage(() => untouched) : undefined))
      .finally(cleanup)
    return cleanup
  }, [store])
  useEffect(() => {
    if (!enabled || state.workspacePage === 'work') {
      return
    }
    let serial: symbol | null = null
    const count = async () => {
      const ticket = Symbol()
      serial = ticket
      const valid = store.captureWorkspacePage()
      const result = await store.listMyWork({ countOnly: true })
      if (ticket === serial && valid()) {
        store.setWorkCount(result.kind === 'ok' ? result.value.badgeCount : null)
      }
    }
    const stop = installWindowVisibilityInterval({
      run: () => void count(),
      intervalMs: 60_000,
      slowWhileUnfocused: true
    })
    return () => {
      serial = null
      stop()
    }
  }, [store, enabled, state.workspacePage])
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
