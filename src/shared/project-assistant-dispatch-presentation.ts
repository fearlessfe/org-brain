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

export function localDispatchWorkspaceText(dispatch: LocalDispatchRecord, t: Translate) {
  if (dispatch.gitDelivery === 'project-directory') {
    return {
      actionLabel: t('projectAssistant.dispatchProjectFolder', 'Project folder'),
      repoName: null,
      delivery: t(
        'projectAssistant.dispatchProjectDelivery',
        'Files stay on this computer for future tasks in this project.'
      ),
      warning: t(
        'projectAssistant.dispatchProjectWarning',
        'The agent can change existing project files and access other files with your local user permissions.'
      )
    }
  }
  if (dispatch.gitDelivery === 'temporary-directory') {
    return {
      actionLabel: t('projectAssistant.dispatchTemporary', 'Temporary folder'),
      repoName: null,
      delivery: t(
        'projectAssistant.dispatchTemporaryDelivery',
        'The reply appears here. Temporary files are removed after the task.'
      ),
      warning: t(
        'projectAssistant.dispatchTemporaryWarning',
        'The agent runs with your local user permissions in an empty folder. It can still access other files on this computer.'
      )
    }
  }
  return {
    actionLabel:
      dispatch.action === 'inspect'
        ? t('projectAssistant.dispatchActionInspect', 'Inspect · read-only')
        : t('projectAssistant.dispatchActionModify', 'Modify · local worktree'),
    repoName:
      dispatch.repositories[0]?.repositoryName ?? t('projectAssistant.repository', 'Repository'),
    delivery: t(
      'projectAssistant.dispatchDeliveryLocalOnly',
      'Delivery: local Git worktree only (no auto-commit, push, or PR)'
    ),
    warning: t(
      'projectAssistant.dispatchTrustBoundaryWarning',
      'Confirming runs this agent on your computer with your local user permissions inside an isolated Git worktree. A Git worktree isolates branches, not your operating system.'
    )
  }
}

export function localDispatchStatusText(dispatch: LocalDispatchRecord, t: Translate): string {
  switch (dispatch.status) {
    case 'awaiting-confirmation':
      return t('projectAssistant.dispatchStatusAwaitingConfirmation', 'Awaiting confirmation')
    case 'queued':
    case 'claimed':
      return t('projectAssistant.dispatchStatusQueued', 'Queued')
    case 'starting':
      return dispatch.gitDelivery !== 'local-worktree-only'
        ? t('projectAssistant.dispatchAgentStarting', 'Starting agent…')
        : t('projectAssistant.dispatchStatusStarting', 'Starting worktree…')
    case 'running':
      return (
        localDispatchStageText(dispatch.stageLabel, t) ??
        t('projectAssistant.dispatchStatusRunning', 'Running locally…')
      )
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

// Host stages are internal identifiers; only these two say whether the agent has begun.
function localDispatchStageText(
  stageLabel: string | null | undefined,
  t: Translate
): string | null {
  if (stageLabel === 'input_accepted') {
    return t('projectAssistant.dispatchStageInputAccepted', 'Task sent to local agent')
  }
  if (stageLabel === 'turn_started') {
    return t('projectAssistant.dispatchStageTurnStarted', 'Local agent is working')
  }
  return null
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
