import type { ReactNode } from 'react'
import type { ApiError } from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { translate } from '@/i18n/i18n'
import type { Resource } from '@/store/project-assistant/assistant-state'

export function AssistantError({ error, retry }: { error: ApiError; retry?: () => void }) {
  return (
    <div role="alert" className="space-y-2 text-sm text-destructive">
      <p>
        {error.code === 'unsupported-capability'
          ? translate(
              'projectAssistant.unavailable',
              'This feature is not available on the connected service yet.'
            )
          : error.code === 'version-conflict'
            ? translate(
                'projectAssistant.conflict',
                'This content changed in another window. Your draft is retained. Review the latest version before saving again.'
              )
            : error.message}
      </p>
      {error.currentVersion !== undefined && (
        <p>
          {translate('projectAssistant.currentVersion', 'Current version: {{version}}', {
            version: error.currentVersion
          })}
        </p>
      )}
      {retry && (
        <Button variant="outline" size="sm" onClick={retry}>
          {translate('projectAssistant.reload', 'Reload')}
        </Button>
      )}
    </div>
  )
}
export function AssistantResource<T>({
  resource,
  children,
  retry
}: {
  resource: Resource<T>
  children: (value: T) => ReactNode
  retry?: () => void
}) {
  if (resource.kind === 'ready') {
    return children(resource.value)
  }
  if (resource.kind === 'error') {
    return <AssistantError error={resource.error} retry={retry} />
  }
  if (resource.kind === 'idle') {
    return null
  }
  return (
    <div role="status" className="flex items-center gap-2 py-3 text-sm text-muted-foreground">
      <LoadingSpinner className="size-4" />
      {translate('projectAssistant.loading', 'Loading…')}
    </div>
  )
}
export function AssistantEmpty({ children }: { children: ReactNode }) {
  return <p className="py-6 text-sm text-muted-foreground">{children}</p>
}
