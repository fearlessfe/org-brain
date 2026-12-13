import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { ExternalLink, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useMediaQuery } from '@/hooks/use-media-query'
import { useTranslate } from '@/i18n/use-translate'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { isActiveLocalDispatchStatus } from '../../../../shared/project-assistant-dispatch-presentation'
import { revealDispatchWorktree } from './reveal-dispatch-worktree'

const AgentTerminalPreview = lazy(() =>
  import('@/components/dashboard/terminal-preview/AgentTerminalPreview').then((module) => ({
    default: module.AgentTerminalPreview
  }))
)

// Below `lg` the page stacks, so the session sits under the conversation at a fixed share instead.
const MIN_SHARE = 0.28
const MAX_SHARE = 0.75
const clampShare = (value: number) => Math.min(MAX_SHARE, Math.max(MIN_SHARE, value))

/** A dispatch's live terminal beside the conversation; a chat session has no terminal to mirror. */
export function AssistantLocalSessionPane({
  target,
  store,
  state
}: {
  target: NonNullable<AssistantState['localSessionPane']>
  store: ProjectAssistantStore
  state: AssistantState
}) {
  const t = useTranslate()
  const wide = useMediaQuery('(min-width: 64rem)')
  const [share, setShare] = useState(0.5)
  const [openingWorktree, setOpeningWorktree] = useState(false)
  const [showOpeningWorktree, setShowOpeningWorktree] = useState(false)
  const [ptyId, setPtyId] = useState<string | null>(null)
  const [sessionLoadFailed, setSessionLoadFailed] = useState(false)
  const [sessionReloadAttempt, setSessionReloadAttempt] = useState(0)
  const drag = useRef<{ pointerId: number; startX: number; startShare: number } | null>(null)
  const seamRef = useRef<HTMLDivElement | null>(null)
  const dispatch =
    state.localDispatches.kind === 'ready'
      ? state.localDispatches.value.items.find((item) => item.id === target.dispatchId)
      : undefined

  useEffect(() => {
    let cancelled = false
    const resolveDispatchTarget = window.api?.projectAssistantLocalSync?.resolveDispatchTarget
    if (typeof resolveDispatchTarget !== 'function') {
      setSessionLoadFailed(true)
      return
    }
    setSessionLoadFailed(false)
    void resolveDispatchTarget({
      cloudProjectId: target.projectId,
      dispatchId: target.dispatchId
    })
      .then((resolved) => {
        if (!cancelled) {
          setPtyId(resolved?.ptyId ?? null)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPtyId(null)
          setSessionLoadFailed(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [target.projectId, target.dispatchId, dispatch?.updatedAt, sessionReloadAttempt])

  useEffect(() => {
    if (!openingWorktree) {
      return
    }
    const timer = setTimeout(() => setShowOpeningWorktree(true), 200)
    return () => {
      clearTimeout(timer)
      setShowOpeningWorktree(false)
    }
  }, [openingWorktree])

  const openWorktree = () => {
    if (openingWorktree) {
      return
    }
    setOpeningWorktree(true)
    void revealDispatchWorktree(target.worktreeId, () => setOpeningWorktree(false))
  }

  const closeLabel = t('projectAssistant.dispatchLocalSessionClose', 'Close local session')
  const openWorktreeLabel = t('projectAssistant.dispatchLocalSessionOpenWorktree', 'Open worktree')
  const waiting = !ptyId && (!dispatch || isActiveLocalDispatchStatus(dispatch.status))

  return (
    <>
      {wide && (
        <div
          ref={seamRef}
          role="separator"
          aria-orientation="vertical"
          aria-label={t('projectAssistant.dispatchLocalSessionResize', 'Resize local session')}
          aria-valuemin={Math.round(MIN_SHARE * 100)}
          aria-valuemax={Math.round(MAX_SHARE * 100)}
          aria-valuenow={Math.round(share * 100)}
          tabIndex={0}
          className="relative ml-2 w-px shrink-0 cursor-col-resize bg-border before:absolute before:inset-y-0 before:-right-1.5 before:-left-1.5 before:content-[''] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId)
            drag.current = { pointerId: event.pointerId, startX: event.clientX, startShare: share }
          }}
          onPointerMove={(event) => {
            const started = drag.current
            const width = seamRef.current?.parentElement?.getBoundingClientRect().width ?? 0
            if (!started || started.pointerId !== event.pointerId || width === 0) {
              return
            }
            setShare(clampShare(started.startShare + (event.clientX - started.startX) / width))
          }}
          onPointerUp={(event) => {
            if (drag.current?.pointerId === event.pointerId) {
              drag.current = null
            }
          }}
          onPointerCancel={() => {
            drag.current = null
          }}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
              return
            }
            event.preventDefault()
            setShare((current) => clampShare(current + (event.key === 'ArrowRight' ? 0.02 : -0.02)))
          }}
        />
      )}
      <section
        aria-label={t('projectAssistant.dispatchLocalSessionTitle', 'Local session')}
        className={`flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card ${
          wide ? 'ml-2' : 'mt-2'
        }`}
        style={{ flex: wide ? `0 0 ${share * 100}%` : '0 0 45%' }}
      >
        <header className="flex h-9 shrink-0 items-center gap-2 border-b border-border pr-1.5 pl-3">
          <span className="truncate text-sm font-medium text-foreground">{target.agent}</span>
          <span className="truncate font-mono text-xs text-muted-foreground">
            {target.worktreeName}
          </span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="ml-auto shrink-0"
            disabled={openingWorktree}
            aria-busy={openingWorktree}
            onClick={openWorktree}
          >
            {showOpeningWorktree ? (
              <LoadingSpinner className="size-3" />
            ) : (
              <ExternalLink className="size-3" />
            )}
            {openWorktreeLabel}
          </Button>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={closeLabel}
                onClick={store.closeLocalSessionPane}
              >
                <X />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {closeLabel}
            </TooltipContent>
          </Tooltip>
        </header>
        <div className="min-h-0 flex-1 overflow-hidden rounded-b-xl">
          {sessionLoadFailed ? (
            <div
              role="alert"
              className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center text-sm text-muted-foreground"
            >
              <p>
                {t(
                  'projectAssistant.dispatchLocalSessionLoadFailed',
                  'Could not load the local session.'
                )}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setSessionReloadAttempt((current) => current + 1)}
              >
                {t('projectAssistant.dispatchLocalSessionRetry', 'Retry')}
              </Button>
            </div>
          ) : ptyId ? (
            <Suspense fallback={null}>
              <AgentTerminalPreview
                ptyId={ptyId}
                className="h-full"
                onRequestClose={store.closeLocalSessionPane}
              />
            </Suspense>
          ) : waiting ? (
            <p
              role="status"
              className="flex h-full items-center justify-center gap-2 px-4 text-center text-sm text-muted-foreground"
            >
              <LoadingSpinner className="size-4" />
              {t(
                'projectAssistant.dispatchLocalSessionWaiting',
                'Waiting for the local session to start…'
              )}
            </p>
          ) : (
            <p className="p-3 text-center text-sm text-muted-foreground">
              {t(
                'projectAssistant.dispatchLocalSessionEnded',
                'This local session is no longer running.'
              )}
            </p>
          )}
        </div>
      </section>
    </>
  )
}
