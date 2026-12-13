// @protected-copy
import type { LocalDispatchRecord } from '@orca-cloud/project-assistant-contract'

type Translate = (key: string, fallback: string) => string

export function isActiveLocalDispatchStatus(status: LocalDispatchRecord['status']): boolean {
  return (
    status === 'queued' ||
    status === 'claimed' ||
    status === 'starting' ||
    status === 'running' ||
    status === 'awaiting-approval' ||
    status === 'awaiting-input' ||
    status === 'recovery-pending'
  )
}

export function localDispatchStatusText(dispatch: LocalDispatchRecord, t: Translate): string {
  switch (dispatch.status) {
    case 'awaiting-confirmation':
      return t('projectAssistant.dispatchStatusAwaitingConfirmation', 'Awaiting confirmation')
    case 'queued':
    case 'claimed':
      return t('projectAssistant.dispatchStatusQueued', 'Queued')
    case 'starting':
      return t('projectAssistant.dispatchStatusStarting', 'Starting worktree…')
    case 'running':
      return dispatch.stageLabel || t('projectAssistant.dispatchStatusRunning', 'Running locally…')
    case 'awaiting-approval':
      return t('projectAssistant.dispatchStatusAwaitingApproval', 'Awaiting local approval')
    case 'awaiting-input':
      return t('projectAssistant.dispatchStatusAwaitingInput', 'Awaiting input in local session')
    case 'recovery-pending':
      return t('projectAssistant.dispatchStatusRecoveryPending', 'Reconnecting local host…')
    case 'revoking':
    case 'revoked':
      return dispatch.revocation?.stopConfirmed
        ? t('projectAssistant.runStoppedAfterRevocation', 'Stopped after revocation')
        : t('projectAssistant.runRevokedAwaitingStop', 'Revoked — waiting for local stop')
    case 'cancelling':
    case 'cancelled':
      return dispatch.revocation?.stopConfirmed
        ? t('projectAssistant.dispatchStoppedAfterCancellation', 'Stopped after cancellation')
        : t('projectAssistant.dispatchCancelledAwaitingStop', 'Cancelled — waiting for local stop')
    case 'completed':
      return t('projectAssistant.dispatchStatusCompleted', 'Completed')
    case 'failed':
      return t('projectAssistant.dispatchStatusFailed', 'Failed')
  }
}

export function localDispatchActionAvailability(
  dispatch: LocalDispatchRecord,
  isRequester: boolean,
  writable: boolean
) {
  const allowed = isRequester && writable
  const completedInspect =
    allowed && dispatch.status === 'completed' && dispatch.action === 'inspect'
  return {
    confirm: allowed && dispatch.status === 'awaiting-confirmation',
    stop: allowed && isActiveLocalDispatchStatus(dispatch.status),
    share:
      completedInspect &&
      dispatch.resultVisibility === 'requester-only' &&
      Boolean(dispatch.resultDigest),
    proposeFollowUp: completedInspect && !dispatch.followUpModifyDispatchId,
    abandonRetry: allowed && dispatch.status === 'recovery-pending',
    retry:
      allowed &&
      (dispatch.status === 'failed' ||
        (dispatch.status === 'cancelled' && dispatch.revocation?.stopConfirmed === true))
  }
}
