import { useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'

export function AssistantMemoryStatus({
  store,
  state
}: {
  store: ProjectAssistantStore
  state: AssistantState
}) {
  const { memoryStatus, projectId } = state
  const version = state.context.kind === 'ready' ? state.context.value.version : null
  useEffect(() => {
    void store.loadMemoryStatus()
  }, [store, projectId, version])
  const status =
    memoryStatus.kind === 'ready' && memoryStatus.value.contextVersion === version
      ? memoryStatus.value
      : null
  const pending = status?.kind === 'pending' || status?.cleanup.kind === 'pending'
  useEffect(() => {
    if (!pending) {
      return
    }
    const timer = setTimeout(() => {
      void store.loadMemoryStatus()
    }, 2000)
    return () => clearTimeout(timer)
  }, [store, pending, memoryStatus])
  let message = translate('projectAssistant.memoryChecking', 'Checking memory index…')
  if (
    memoryStatus.kind === 'error' ||
    status?.kind === 'degraded' ||
    status?.cleanup.kind === 'degraded'
  ) {
    message = translate(
      'projectAssistant.memoryIndexUnavailable',
      'Memory indexing is unavailable. Saved context is still available.'
    )
  } else if (pending) {
    message = translate(
      'projectAssistant.memoryIndexPending',
      'Memory synchronization is pending. Saved context is already available.'
    )
  } else if (status?.kind === 'synced') {
    message = translate('projectAssistant.memoryIndexSynced', 'Memory index is synchronized.')
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p aria-live="polite" className="text-xs text-muted-foreground">
        {message}
      </p>
      <Button
        variant="ghost"
        size="sm"
        disabled={memoryStatus.kind === 'loading'}
        onClick={() => {
          void store.loadMemoryStatus()
        }}
      >
        {translate('projectAssistant.checkMemoryStatus', 'Check memory status')}
      </Button>
    </div>
  )
}
