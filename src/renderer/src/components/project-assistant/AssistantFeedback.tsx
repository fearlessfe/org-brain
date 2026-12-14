import { assistantErrorMessages } from '@/store/project-assistant/assistant-error-messages'
import type { ReactNode } from 'react'
import type { ApiError } from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { Resource } from '@/store/project-assistant/assistant-state'

function localErrorMessage(t: Translate, message: string): string {
  switch (message) {
    case assistantErrorMessages.deliverableUploadRejected:
      return t('projectAssistant.deliverableUploadRejected', message)
    case assistantErrorMessages.deliverableUploadUnreachable:
      return t('projectAssistant.deliverableUploadUnreachable', message)
    case assistantErrorMessages.invalidCliStages:
      return t('projectAssistant.invalidCliStages', message)
    case assistantErrorMessages.requestEnded:
      return t('projectAssistant.requestEnded', message)
    case assistantErrorMessages.sourceNotFoundInHistory:
      return t('projectAssistant.sourceNotFoundInHistory', message)
    case assistantErrorMessages.serviceUnreachable:
      return t('projectAssistant.serviceUnreachable', message)
    case assistantErrorMessages.conversationChanged:
      return t('projectAssistant.conversationChanged', message)
    default:
      return message
  }
}

function errorMessageFor(t: Translate, error: ApiError): string {
  switch (error.code) {
    case 'unsupported-capability':
      return t(
        'projectAssistant.unavailable',
        'This feature is not available on the connected service yet.'
      )
    case 'version-conflict':
      return t(
        'projectAssistant.conflict',
        'This content changed in another window. Your draft is retained. Review the latest version before saving again.'
      )
    case 'host-revoked':
      return t(
        'projectAssistant.errorHostRevoked',
        'This execution host was revoked. Pair a host again before running local tasks.'
      )
    case 'room-access-revoked':
      return t(
        'projectAssistant.errorRoomAccessRevoked',
        'Your access to this room was revoked. Ask a workspace owner or maintainer to share it again.'
      )
    case 'run-revoked':
      return t(
        'projectAssistant.errorRunRevoked',
        'This execution run was revoked and is awaiting local stop confirmation.'
      )
    case 'forbidden':
      return t(
        'projectAssistant.errorForbidden',
        'You do not have permission to perform this action.'
      )
    case 'invitation-expired':
      return t(
        'projectAssistant.errorInvitationExpired',
        'This invitation has expired. Request a new invitation from a workspace owner or maintainer.'
      )
    case 'invitation-exhausted':
      return t(
        'projectAssistant.errorInvitationExhausted',
        'This invitation has reached its usage limit. Request a new invitation.'
      )
    case 'active-turn':
    case 'attempt-conflict':
    case 'cancelled':
    case 'cursor-expired':
    case 'idempotency-conflict':
    case 'input-too-large':
    case 'invalid-input':
    case 'model-failed':
    case 'not-found':
    case 'project-archived':
    case 'quota-exceeded':
    case 'service-unavailable':
    case 'unauthenticated':
      break
  }
  return localErrorMessage(t, error.message)
}

export function AssistantError({ error, retry }: { error: ApiError; retry?: () => void }) {
  const t = useTranslate()
  return (
    <div role="alert" className="space-y-2 text-sm text-destructive">
      <p>{errorMessageFor(t, error)}</p>
      {error.currentVersion !== undefined && (
        <p>
          {t('projectAssistant.currentVersion', 'Current version: {{version}}', {
            version: error.currentVersion
          })}
        </p>
      )}
      {retry && (
        <Button variant="outline" size="sm" onClick={retry}>
          {t('projectAssistant.reload', 'Reload')}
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
  const t = useTranslate()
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
      {t('projectAssistant.loading', 'Loading…')}
    </div>
  )
}
export function AssistantEmpty({ children }: { children: ReactNode }) {
  return <p className="py-6 text-sm text-muted-foreground">{children}</p>
}
