import type { LocalDispatchRecord } from '@orca-cloud/project-assistant-contract'
import { ExternalLink, GitBranch, Lock, Loader2, Share2, Terminal, Wrench } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { LocalDispatchResolvedTarget } from '../../../../shared/project-assistant-local-sync'
import { AssistantMarkdown } from './AssistantMarkdown'
import { Button } from '@/components/ui/button'
import { SecuritySurface } from '@/components/ui/security-surface'
import { useTranslate } from '@/i18n/use-translate'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { useAppStore } from '@/store'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'

function isActiveDispatchStatus(status: LocalDispatchRecord['status']): boolean {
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

async function revealDispatchWorktree(worktreeId: string, onSettled: () => void): Promise<void> {
  try {
    if (!activateAndRevealWorktree(worktreeId, { providesInitialSurface: true })) {
      await useAppStore.getState().fetchAllWorktrees()
      activateAndRevealWorktree(worktreeId, { providesInitialSurface: true })
    }
  } finally {
    onSettled()
  }
}

export function LocalDispatchCard({
  dispatch,
  store,
  state,
  readOnly = false
}: {
  dispatch: LocalDispatchRecord
  store: ProjectAssistantStore
  state: AssistantState
  readOnly?: boolean
}) {
  const t = useTranslate()
  const [localTarget, setLocalTarget] = useState<LocalDispatchResolvedTarget | null>(null)
  const [openingSession, setOpeningSession] = useState(false)
  const [confirmingAbandonRetry, setConfirmingAbandonRetry] = useState(false)

  const viewerSubject =
    state.session.kind === 'ready' && state.session.value.kind === 'signed-in'
      ? state.session.value.subject
      : null
  const isRequester = viewerSubject !== null && dispatch.requestedBy === viewerSubject
  const busy = state.pending !== null
  const repoName =
    dispatch.repositories[0]?.repositoryName ?? t('projectAssistant.repository', 'Repository')
  const agentLabel = dispatch.resolvedAgent ?? dispatch.preferredAgent

  useEffect(() => {
    if (!isRequester || dispatch.status === 'awaiting-confirmation') {
      return
    }
    const localSync = window.api?.projectAssistantLocalSync
    if (!localSync || typeof localSync.resolveDispatchTarget !== 'function') {
      return
    }
    let cancelled = false
    void localSync
      .resolveDispatchTarget({
        cloudProjectId: dispatch.projectId,
        dispatchId: dispatch.id
      })
      .then((resolved) => {
        if (!cancelled) {
          setLocalTarget(resolved)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [dispatch.id, dispatch.projectId, dispatch.status, dispatch.updatedAt, isRequester])

  const openNativeWorktree = async () => {
    if (!localTarget || openingSession) {
      return
    }
    setOpeningSession(true)
    await revealDispatchWorktree(localTarget.worktreeId, () => setOpeningSession(false))
  }

  const statusText = (() => {
    switch (dispatch.status) {
      case 'awaiting-confirmation':
        return t('projectAssistant.dispatchStatusAwaitingConfirmation', 'Awaiting confirmation')
      case 'queued':
      case 'claimed':
        return t('projectAssistant.dispatchStatusQueued', 'Queued')
      case 'starting':
        return t('projectAssistant.dispatchStatusStarting', 'Starting worktree…')
      case 'running':
        return (
          dispatch.stageLabel || t('projectAssistant.dispatchStatusRunning', 'Running locally…')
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
          : t(
              'projectAssistant.dispatchCancelledAwaitingStop',
              'Cancelled — waiting for local stop'
            )
      case 'completed':
        return t('projectAssistant.dispatchStatusCompleted', 'Completed')
      case 'failed':
        return t('projectAssistant.dispatchStatusFailed', 'Failed')
    }
  })()

  const actionLabel =
    dispatch.action === 'inspect'
      ? t('projectAssistant.dispatchActionInspect', 'Inspect · read-only')
      : t('projectAssistant.dispatchActionModify', 'Modify · local worktree')

  const inner = (
    <div className="space-y-2.5 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 font-medium text-foreground">
            <Terminal className="size-3.5 shrink-0" />
            {actionLabel}
          </span>
          <span>·</span>
          <span className="font-mono">{repoName}</span>
          <span>·</span>
          <span>{agentLabel}</span>
          {dispatch.hostLabel && (
            <>
              <span>·</span>
              <span>{dispatch.hostLabel}</span>
            </>
          )}
        </div>
        <span className="inline-flex items-center gap-1.5">
          {isActiveDispatchStatus(dispatch.status) && (
            <Loader2 className="size-3 animate-spin motion-reduce:animate-none" />
          )}
          {dispatch.resultVisibility === 'requester-only' && (
            <Lock className="size-3 shrink-0" aria-hidden="true" />
          )}
          <span>{statusText}</span>
        </span>
      </div>

      <p className="font-medium text-foreground">{dispatch.taskTitle}</p>

      {dispatch.status === 'awaiting-confirmation' && dispatch.taskPrompt && (
        <div className="space-y-2 rounded-md border border-border/70 bg-background/60 p-2.5 text-xs">
          <p className="max-h-36 overflow-y-auto whitespace-pre-wrap text-muted-foreground scrollbar-sleek">
            {dispatch.taskPrompt}
          </p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
            <span>
              {t(
                'projectAssistant.dispatchDeliveryLocalOnly',
                'Delivery: local Git worktree only (no auto-commit, push, or PR)'
              )}
            </span>
            <span>·</span>
            <span>
              {dispatch.resultVisibility === 'requester-only'
                ? t('projectAssistant.dispatchVisibilityPrivate', 'Visibility: only you')
                : t('projectAssistant.dispatchVisibilityRoom', 'Visibility: shared room')}
            </span>
          </div>
          <p className="text-muted-foreground">
            {t(
              'projectAssistant.dispatchTrustBoundaryWarning',
              'Confirming runs this agent on your computer with your local user permissions inside an isolated Git worktree. A Git worktree isolates branches, not your operating system.'
            )}
          </p>
        </div>
      )}

      {(dispatch.branchName || dispatch.worktreeName) && (
        <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-muted-foreground">
          <GitBranch className="size-3.5 shrink-0" />
          {dispatch.branchName && <span>{dispatch.branchName}</span>}
          {dispatch.worktreeName && <span>({dispatch.worktreeName})</span>}
          {dispatch.diffStats && (
            <span className="tabular-nums">
              · {dispatch.diffStats.filesChanged}{' '}
              {t('projectAssistant.dispatchFilesChanged', 'files')} · +
              {dispatch.diffStats.insertions} / -{dispatch.diffStats.deletions}
            </span>
          )}
        </div>
      )}

      {dispatch.summaryRedactedForRoom && (
        <p className="text-xs text-muted-foreground">
          {t(
            'projectAssistant.dispatchRedactedSummary',
            'Private read-only inspection result — visible only to the requester until shared.'
          )}
        </p>
      )}

      {dispatch.summaryText && (
        <div className="rounded-md border border-border/60 bg-background/50 p-3">
          <AssistantMarkdown text={dispatch.summaryText} />
        </div>
      )}

      {dispatch.errorMessage && (
        <p role="status" className="text-xs text-destructive">
          {dispatch.errorMessage}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        {dispatch.status === 'awaiting-confirmation' && isRequester && !readOnly && (
          <>
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={() => {
                void store.confirmLocalDispatch(dispatch.id, dispatch.proposalHash)
              }}
            >
              {t('projectAssistant.dispatchConfirmRun', 'Confirm & run locally')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                void store.cancelLocalDispatch(dispatch.id)
              }}
            >
              {t('projectAssistant.cancel', 'Cancel')}
            </Button>
          </>
        )}

        {localTarget && dispatch.status !== 'awaiting-confirmation' && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={openingSession}
            onClick={() => {
              void openNativeWorktree()
            }}
          >
            <ExternalLink className="size-3.5" />
            {t('projectAssistant.dispatchOpenLocalSession', 'Open local session')}
          </Button>
        )}

        {isActiveDispatchStatus(dispatch.status) && isRequester && !readOnly && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              void store.cancelLocalDispatch(dispatch.id)
            }}
          >
            {t('projectAssistant.stop', 'Stop')}
          </Button>
        )}

        {dispatch.status === 'completed' &&
          dispatch.action === 'inspect' &&
          isRequester &&
          !readOnly && (
            <>
              {dispatch.resultVisibility === 'requester-only' && dispatch.resultDigest && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    if (dispatch.resultDigest) {
                      void store.shareLocalDispatchResult(dispatch.id, dispatch.resultDigest)
                    }
                  }}
                >
                  <Share2 className="size-3.5" />
                  {t('projectAssistant.dispatchShareToRoom', 'Share to room')}
                </Button>
              )}
              {!dispatch.followUpModifyDispatchId && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    void store.proposeFollowUpModifyDispatch(dispatch.id)
                  }}
                >
                  <Wrench className="size-3.5" />
                  {t('projectAssistant.dispatchProposeFix', 'Propose fix')}
                </Button>
              )}
            </>
          )}

        {dispatch.status === 'recovery-pending' &&
          isRequester &&
          !readOnly &&
          (confirmingAbandonRetry ? (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-border/70 bg-background/60 px-2.5 py-1.5 text-xs">
              <span className="text-muted-foreground">
                {t(
                  'projectAssistant.dispatchAbandonRetryWarning',
                  'Previous local host outcome is unknown. Abandon it and start a new attempt?'
                )}
              </span>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={busy}
                onClick={() => {
                  setConfirmingAbandonRetry(false)
                  void store.retryLocalDispatch(dispatch.id)
                }}
              >
                {t('projectAssistant.dispatchConfirmAbandonRetry', 'Confirm abandon & retry')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setConfirmingAbandonRetry(false)
                }}
              >
                {t('projectAssistant.cancel', 'Cancel')}
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setConfirmingAbandonRetry(true)
              }}
            >
              {t('projectAssistant.dispatchAbandonAndRetry', 'Abandon & retry')}
            </Button>
          ))}

        {(dispatch.status === 'failed' ||
          (dispatch.status === 'cancelled' && dispatch.revocation?.stopConfirmed === true)) &&
          isRequester &&
          !readOnly && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                void store.retryLocalDispatch(dispatch.id)
              }}
            >
              {t('projectAssistant.dispatchRetry', 'Retry')}
            </Button>
          )}
      </div>
    </div>
  )

  if (dispatch.status === 'awaiting-confirmation') {
    return <SecuritySurface>{inner}</SecuritySurface>
  }

  return <div className="rounded-lg border border-border bg-card/40 p-3.5">{inner}</div>
}
