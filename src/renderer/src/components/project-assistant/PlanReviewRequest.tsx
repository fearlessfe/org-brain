import { useEffect, useState } from 'react'
import type { ApiError, OperationInput, Subject } from '@orca-cloud/project-assistant-contract'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantError } from './AssistantFeedback'

type Input = OperationInput<'planReviewRequest'>
export function PlanReviewRequest({
  store,
  planId,
  version,
  revision,
  workRevision,
  reviewer,
  name,
  disabled
}: {
  store: ProjectAssistantStore
  planId: Input['planId']
  version: number
  revision: number
  workRevision: number
  reviewer: Subject
  name: string
  disabled: boolean
}) {
  const t = useTranslate()
  const [invitationId, setInvitation] = useState<string | null>()
  const [error, setError] = useState<ApiError>()
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    let active = true
    void store.planReviewRequest({ planId, version, action: { kind: 'status' } }).then((result) => {
      if (!active) {
        return
      }
      if (result.kind === 'ok') {
        setInvitation(result.value.invitationId)
        setError(undefined)
      } else {
        setError(result.error)
      }
    })
    return () => {
      active = false
    }
  }, [store, planId, version, revision, workRevision, refresh])
  async function change() {
    setBusy(true)
    const requestId = createNonSecureContextUuid()
    const result = await store.planReviewRequest({
      planId,
      version,
      action: invitationId
        ? { kind: 'withdraw', invitationId, requestId }
        : { kind: 'request', requestId, reviewer, expectedRevision: revision }
    })
    setBusy(false)
    if (result.kind === 'error') {
      setError(result.error)
    } else {
      setInvitation(result.value.invitationId)
      setError(undefined)
    }
  }
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">
          {t('projectAssistant.workReviewer', 'Reviewer · {{name}}', { name })}
        </span>
        <Button
          variant="outline"
          size="sm"
          disabled={disabled || busy || invitationId === undefined || !!error}
          onClick={() => void change()}
        >
          {invitationId
            ? t('projectAssistant.workWithdraw', 'Withdraw review request')
            : t('projectAssistant.workInvite', 'Request review')}
        </Button>
      </div>
      {error && <AssistantError error={error} retry={() => setRefresh(refresh + 1)} />}
    </div>
  )
}
