import type { LocalDispatchRecord } from '@orca-cloud/project-assistant-contract'
import { ExternalLink, GitBranch, Lock, Loader2, Share2, Terminal, Wrench } from 'lucide-react'
import { useEffect, useState } from 'react'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  isActiveLocalDispatchStatus,
  localDispatchActionAvailability,
  localDispatchStatusText,
  localDispatchWorkspaceText
} from '../../../../shared/project-assistant-dispatch-presentation'
import type { LocalDispatchResolvedTarget } from '../../../../shared/project-assistant-local-sync'
import { AssistantMarkdown } from './AssistantMarkdown'
import { Button } from '@/components/ui/button'
import { SecuritySurface } from '@/components/ui/security-surface'
import { useTranslate } from '@/i18n/use-translate'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import {
  activateAiVaultStructuredSession,
  structuredSessionOpenFeedback
} from '@/lib/agent-session/open/activate-ai-vault-structured-session'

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
  const { repoName, actionLabel, delivery, warning } = localDispatchWorkspaceText(dispatch, t)
  const agentLabel = dispatch.resolvedAgent ?? dispatch.preferredAgent

  useEffect(() => {
    if (
      !isRequester ||
      dispatch.gitDelivery !== 'local-worktree-only' ||
      dispatch.status === 'awaiting-confirmation'
    ) {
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
  }, [
    dispatch.id,
    dispatch.projectId,
    dispatch.gitDelivery,
    dispatch.status,
    dispatch.updatedAt,
    isRequester
  ])

  const canOpenSession =
    isRequester &&
    localTarget?.dispatchId === dispatch.id &&
    dispatch.status !== 'awaiting-confirmation'

  const openLocalSession = () => {
    if (!canOpenSession || openingSession) {
      return
    }
    if (localTarget.sessionId) {
      setOpeningSession(true)
      void activateAiVaultStructuredSession({
        structuredSession: {
          workspaceId: localTarget.worktreeId,
          sessionId: localTarget.sessionId
        },
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        agent: agentLabel
      })
        .catch(() => structuredSessionOpenFeedback.unavailable(agentLabel))
        .finally(() => setOpeningSession(false))
      return
    }
    store.openLocalSessionPane({
      dispatchId: dispatch.id,
      projectId: dispatch.projectId,
      worktreeId: localTarget.worktreeId,
      worktreeName: localTarget.worktreeName,
      agent: agentLabel
    })
  }

  const statusText = localDispatchStatusText(dispatch, t)
  const actions = localDispatchActionAvailability(dispatch, isRequester, !readOnly)

  const inner = (
    <div className="space-y-2.5 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 font-medium text-foreground">
            <Terminal className="size-3.5 shrink-0" />
            {actionLabel}
          </span>
          {repoName && (
            <>
              <span>·</span>
              <span className="font-mono">{repoName}</span>
            </>
          )}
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
          {isActiveLocalDispatchStatus(dispatch.status) && (
            <Loader2 className="size-3 animate-spin motion-reduce:animate-none" />
          )}
          {dispatch.resultVisibility === 'requester-only' && (
            <Lock className="size-3 shrink-0" aria-hidden="true" />
          )}
          <span>{statusText}</span>
        </span>
      </div>

      {canOpenSession && localTarget.sessionId ? (
        <Button
          type="button"
          variant="link"
          size="inlineInherit"
          className="max-w-full whitespace-normal break-words text-left"
          disabled={openingSession}
          onClick={openLocalSession}
        >
          {dispatch.taskTitle}
        </Button>
      ) : (
        <p className="font-medium text-foreground">{dispatch.taskTitle}</p>
      )}

      {dispatch.status === 'awaiting-confirmation' && dispatch.taskPrompt && (
        <div className="space-y-2 rounded-md border border-border/70 bg-background/60 p-2.5 text-xs">
          <p className="max-h-36 overflow-y-auto whitespace-pre-wrap text-muted-foreground scrollbar-sleek">
            {dispatch.taskPrompt}
          </p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
            <span>{delivery}</span>
            <span>·</span>
            <span>
              {dispatch.resultVisibility === 'requester-only'
                ? t('projectAssistant.dispatchVisibilityPrivate', 'Visibility: only you')
                : t('projectAssistant.dispatchVisibilityRoom', 'Visibility: shared room')}
            </span>
          </div>
          <p className="text-muted-foreground">{warning}</p>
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
        {actions.confirm && (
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

        {canOpenSession && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={openingSession}
            onClick={openLocalSession}
          >
            <ExternalLink className="size-3.5" />
            {t('projectAssistant.dispatchOpenLocalSession', 'Open local session')}
          </Button>
        )}

        {actions.stop && (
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

        {(actions.share || actions.proposeFollowUp) && (
          <>
            {actions.share && (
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
            {actions.proposeFollowUp && (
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

        {actions.abandonRetry &&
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

        {actions.retry && (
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

  return <div className="rounded-xl border border-border bg-card/40 p-3.5">{inner}</div>
}
