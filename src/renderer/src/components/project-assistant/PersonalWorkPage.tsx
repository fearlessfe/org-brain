import type {
  ApiError,
  OperationOutput,
  PersonalWorkItem,
  ProjectId
} from '@orca-cloud/project-assistant-contract'
import { ArrowRight, ClipboardCheck, RefreshCw, Undo2 } from 'lucide-react'
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantEmpty, AssistantError } from './AssistantFeedback'
import { useDelayedBusy } from './use-repository-row-actions'

type Props = {
  store: ProjectAssistantStore
  state: AssistantState
  active: boolean
  onOpen: (resolved: OperationOutput<'resolveWorkTarget'>) => Promise<void>
  onCount: (count: number) => void
}

type Page = OperationOutput<'listMyWork'>

function WorkRow({
  item,
  disabled,
  onOpen
}: {
  item: PersonalWorkItem
  disabled: boolean
  onOpen: () => void
}) {
  const t = useTranslate()
  const locale = useIntlLocale()
  const inspect = item.kind === 'inspect-submission'
  const action = inspect
    ? t('projectAssistant.workInspect', 'Review submission')
    : t('projectAssistant.workRework', 'View feedback')
  return (
    <li className="flex flex-wrap items-center gap-3 py-4">
      <div className="min-w-0 flex-auto basis-64 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {inspect ? (
            <Badge variant="secondary">
              <ClipboardCheck />
              {t('projectAssistant.workPending', 'Awaiting review')}
            </Badge>
          ) : (
            <Badge variant="warning">
              <Undo2 />
              {t('projectAssistant.workReturned', 'Needs rework')}
            </Badge>
          )}
          <span className="wrap-anywhere">{item.project.name}</span>
        </div>
        <h3 className="text-sm font-medium wrap-anywhere">{item.title}</h3>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span>
            {t('projectAssistant.workSubmission', 'v{{version}} · Submission #{{revision}}', {
              version: item.target.version,
              revision: item.target.submission
            })}
          </span>
          {item.currentVersion !== item.target.version && (
            <span>
              {t('projectAssistant.workLatest', 'Latest version is v{{version}}', {
                version: item.currentVersion
              })}
            </span>
          )}
          <time dateTime={item.enteredAt}>
            {new Date(item.enteredAt).toLocaleString(locale, {
              dateStyle: 'medium',
              timeStyle: 'short'
            })}
          </time>
        </div>
      </div>
      <Button variant="outline" size="sm" disabled={disabled} onClick={onOpen}>
        {action}
        <span className="sr-only">{item.title}</span>
        <ArrowRight />
      </Button>
    </li>
  )
}

export function PersonalWorkPage({ store, state, active, onOpen, onCount }: Props) {
  const t = useTranslate()
  const [filter, setFilter] = useState<ProjectId>()
  const [page, setPage] = useState<Page>()
  const [error, setError] = useState<ApiError>()
  const [expired, setExpired] = useState(false)
  const [busy, setBusy] = useState(false)
  const showSpinner = useDelayedBusy(busy)
  const request = useRef<symbol | null>(null)
  const [visible, setVisible] = useState(false)
  const projects =
    state.projects.kind === 'ready'
      ? state.projects.value.items.filter((project) => project.status === 'active')
      : []
  const enabled =
    active && state.session.kind === 'ready' && state.session.value.kind === 'signed-in'

  if (!enabled && (visible || busy)) {
    setVisible(false)
    setBusy(false)
  }
  if (
    filter &&
    state.projects.kind === 'ready' &&
    !projects.some((project) => project.id === filter)
  ) {
    setFilter(undefined)
    setPage(undefined)
  }

  function startRequest() {
    const id = Symbol()
    request.current = id
    const valid = store.captureWorkspacePage()
    setBusy(true)
    setError(undefined)
    return () => id === request.current && valid()
  }

  async function load(mode: 'refresh' | 'more' | 'expired') {
    if (!enabled) {
      return
    }
    const valid = startRequest()
    setExpired(mode === 'expired')
    const append = mode === 'more'
    const items = new Map((append ? page?.items : [])?.map((item) => [item.itemKey, item]))
    let cursor = append ? page?.nextCursor : null
    let restore = append ? 0 : (page?.items.length ?? 0)
    for (;;) {
      const result = await store.listMyWork({ projectId: filter, cursor: cursor ?? undefined })
      if (!valid()) {
        return
      }
      if (result.kind === 'error') {
        if (
          cursor &&
          (result.error.code === 'invalid-input' || result.error.code === 'cursor-expired')
        ) {
          cursor = null
          items.clear()
          restore = 0
          continue
        }
        setPage(undefined)
        store.setWorkCount(null)
        setError(result.error)
        break
      }
      const data = result.value
      for (const item of data.items) {
        items.set(item.itemKey, item)
      }
      cursor = data.nextCursor
      if (!cursor || items.size >= restore) {
        setPage({ ...data, items: Array.from(items.values()) })
        setVisible(true)
        onCount(data.badgeCount)
        break
      }
    }
    setBusy(false)
  }

  async function open(itemKey: string) {
    if (!enabled || busy) {
      return
    }
    const valid = startRequest()
    setExpired(false)
    const result = await store.resolveWorkTarget({ itemKey })
    if (!valid()) {
      return
    }
    if (result.kind === 'error' && result.error.code !== 'not-found') {
      setError(result.error)
      setBusy(false)
      return
    }
    if (result.kind === 'ok') {
      try {
        await onOpen(result.value)
        if (valid()) {
          setBusy(false)
        }
        return
      } catch {
        if (!valid()) {
          return
        }
      }
    }
    setVisible(false)
    await load('expired')
  }

  const refresh = useEffectEvent((force: boolean) => {
    if (force || (!busy && !document.hidden)) {
      void load('refresh')
    }
  })

  useLayoutEffect(() => {
    return () => {
      request.current = null
    }
  }, [enabled, filter, store])

  useEffect(() => {
    if (!enabled) {
      return
    }
    refresh(true)
    const update = () => refresh(false)
    const timer = setInterval(update, 30000)
    window.addEventListener('focus', update)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', update)
    }
  }, [enabled, filter, store])

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b border-border py-3">
        <h2 className="text-base font-semibold">{t('projectAssistant.myWork', 'My work')}</h2>
        {visible && page && <Badge variant="secondary">{page.total}</Badge>}
        <div className="ml-auto flex min-w-0 items-center gap-2">
          <Select
            value={filter ?? 'all'}
            disabled={busy}
            onValueChange={(value) => {
              setPage(undefined)
              setFilter(projects.find((project) => project.id === value)?.id)
            }}
          >
            <SelectTrigger
              size="sm"
              className="min-w-0 max-w-60"
              aria-label={t('projectAssistant.workFilter', 'Filter by workspace')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t('projectAssistant.workAll', 'All workspaces')}</SelectItem>
              {projects.map((project) => (
                <SelectItem key={project.id} value={project.id}>
                  {project.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={busy}
            aria-label={t('projectAssistant.reload', 'Reload')}
            onClick={() => void load('refresh')}
          >
            {showSpinner ? <LoadingSpinner /> : <RefreshCw />}
          </Button>
        </div>
      </div>
      {error && <AssistantError error={error} retry={() => void load('refresh')} />}
      {expired && (
        <p role="status" className="py-2 text-sm text-muted-foreground">
          {t(
            'projectAssistant.workUnavailable',
            'This item has been handled or is no longer available.'
          )}
        </p>
      )}
      <div
        className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek"
        aria-busy={busy}
        style={{ visibility: visible ? undefined : 'hidden' }}
      >
        {page && page.items.length === 0 && (
          <AssistantEmpty>
            {t('projectAssistant.workEmpty', 'No submissions to review or tasks to rework.')}
          </AssistantEmpty>
        )}
        <ul className="divide-y divide-border">
          {page?.items.map((item) => (
            <WorkRow
              key={item.itemKey}
              item={item}
              disabled={busy}
              onOpen={() => void open(item.itemKey)}
            />
          ))}
        </ul>
        {page?.nextCursor && (
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void load('more')}>
            {t('projectAssistant.loadMore', 'Load more')}
          </Button>
        )}
      </div>
    </>
  )
}
