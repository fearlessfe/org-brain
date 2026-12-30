import { useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'

export function AssistantMemoryStatus({
  store,
  state
}: {
  store: ProjectAssistantStore
  state: AssistantState
}) {
  const t = useTranslate()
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
  let message = t('projectAssistant.memoryChecking', 'Checking memory index…')
  const memory = state.capabilities?.kind === 'ready' ? state.capabilities.value.memory : null
  if (memoryStatus.kind === 'error') {
    message = t(
      'projectAssistant.memoryIndexUnknown',
      'Index status is unknown. Saved project context is available.'
    )
  } else if (status?.kind === 'degraded' && status.reason === 'unsupported') {
    message =
      memory?.kind === 'supported'
        ? t(
            'projectAssistant.memoryIndexManaged',
            'Conversation memory is enabled. The service does not report indexing progress. Saved project context is available.'
          )
        : memory?.kind === 'unsupported'
          ? t(
              'projectAssistant.memoryNotConfigured',
              'Conversation memory is disabled. Saved project context is available.'
            )
          : t(
              'projectAssistant.memoryIndexUnknown',
              'Index status is unknown. Saved project context is available.'
            )
  } else if (status?.kind === 'degraded' || status?.cleanup.kind === 'degraded') {
    message = t(
      'projectAssistant.memoryIndexUnavailable',
      'Memory indexing is unavailable. Saved context is still available.'
    )
  } else if (pending) {
    message = t(
      'projectAssistant.memoryIndexPending',
      'Memory synchronization is pending. Saved context is already available.'
    )
  } else if (status?.kind === 'synced') {
    message = t('projectAssistant.memoryIndexSynced', 'Memory index is synchronized.')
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
        {t('projectAssistant.checkMemoryStatus', 'Check memory status')}
      </Button>
    </div>
  )
}
