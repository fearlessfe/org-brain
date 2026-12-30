import type {
  ApiError,
  OperationInput,
  WorkGroup,
  OperationOutput,
  PersonalWorkItem,
  ProjectId
} from '@orca-cloud/project-assistant-contract'
import { RefreshCw } from 'lucide-react'
import {
  workGroupNames,
  workGroups,
  workRefreshDelay
} from '../../../../shared/project-assistant-work'
import { PersonalWorkRow } from './PersonalWorkRow'
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { installWorkRefresh } from './use-workspace-refresh'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { WorkspaceFilter } from './WorkspaceFilter'
import { useTranslate } from '@/i18n/use-translate'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantEmpty, AssistantError } from './AssistantFeedback'
import { useDelayedBusy } from './use-repository-row-actions'

type Props = {
  store: ProjectAssistantStore
  state: AssistantState
  active: boolean
  onOpen: (resolved: OperationOutput<'resolveWorkTarget'>) => Promise<void>
  onCount: (count: number, hasRisk?: boolean) => void
}

type Page = OperationOutput<'listMyWork'>

export function PersonalWorkPage({ store, state, active, onOpen, onCount }: Props) {
  const t = useTranslate()
  const activity =
    state.workCapabilities.kind === 'ready' && state.workCapabilities.value.workActivity
  const [selected, setSelected] = useState<WorkGroup>('action')
  const group = activity ? selected : undefined
  const labels = workGroupNames(t)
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
    let revision = store.getState().workRevision
    setExpired(mode === 'expired')
    const append = mode === 'more'
    const items = new Map((append ? page?.items : [])?.map((item) => [item.itemKey, item]))
    let cursor = append ? page?.nextCursor : null
    let restore = append ? 0 : (page?.items.length ?? 0)
    for (;;) {
      const result = await store.listMyWork({
        projectId: filter,
        group,
        cursor: cursor ?? undefined
      })
      if (!valid()) {
        return
      }
      const expiredCursor =
        cursor &&
        result.kind === 'error' &&
        (result.error.code === 'invalid-input' || result.error.code === 'cursor-expired')
      if (expiredCursor || revision !== store.getState().workRevision) {
        revision = store.getState().workRevision
        setVisible(false)
        setPage(undefined)
        store.setWorkCount(null)
        cursor = null
        items.clear()
        restore = 0
        continue
      }
      if (result.kind === 'error') {
        if (group && result.error.code === 'invalid-input') {
          void store.probeWorkCapabilities()
        }
        setPage(undefined)
        store.setWorkCount(null)
        setError(result.error)
        break
      }
      const data = result.value
      if (Boolean(data.counts) !== Boolean(group)) {
        setPage(undefined)
        void store.probeWorkCapabilities()
        break
      }
      for (const item of data.items) {
        items.set(item.itemKey, item)
      }
      cursor = data.nextCursor
      if (!cursor || items.size >= restore) {
        setPage({ ...data, items: Array.from(items.values()) })
        setVisible(true)
        onCount(data.badgeCount, data.hasRisk)
        break
      }
    }
    setBusy(false)
  }

  async function update(item: PersonalWorkItem, action: OperationInput<'updateMyWork'>['action']) {
    if (!enabled || busy || item.stateRevision === undefined) {
      return
    }
    const valid = startRequest()
    const result = await store.updateMyWork({
      itemKey: item.itemKey,
      expectedRevision: item.stateRevision,
      action
    })
    if (!valid()) {
      return
    }
    if (result.kind === 'error' && !['version-conflict', 'not-found'].includes(result.error.code)) {
      setError(result.error)
      setBusy(false)
      return
    }
    setVisible(false)
    await load(result.kind === 'error' ? 'expired' : 'refresh')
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
        const { item } = result.value
        if (!item.seenAt && item.stateRevision !== undefined) {
          void store.updateMyWork({
            itemKey,
            expectedRevision: item.stateRevision,
            action: { kind: 'seen' }
          })
        }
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

  useEffect(() => {
    const delay = workRefreshDelay(page)
    if (!enabled || !visible || delay >= 15000) {
      return
    }
    const timer = window.setTimeout(() => refresh(false), delay)
    return () => window.clearTimeout(timer)
  }, [enabled, visible, page])

  useLayoutEffect(() => {
    return () => {
      request.current = null
    }
  }, [enabled, filter, group, store])

  useEffect(() => {
    if (!enabled) {
      return
    }
    return installWorkRefresh(store, 15_000, (initial) => refresh(initial))
  }, [enabled, filter, group, store])

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b border-border py-3">
        <h2 className="text-lg font-semibold">{t('projectAssistant.myWork', 'My work')}</h2>
        {!activity && visible && page && <Badge variant="secondary">{page.total}</Badge>}
        <div className="ml-auto flex min-w-0 items-center gap-2">
          <WorkspaceFilter
            store={store}
            state={state}
            disabled={busy}
            projectId={filter}
            onChange={(next) => {
              setPage(undefined)
              setFilter(next)
            }}
          />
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
      {activity && (
        <div className="flex flex-wrap gap-1 border-b border-border py-2">
          {workGroups.map((value) => (
            <Button
              key={value}
              variant={value === group ? 'secondary' : 'ghost'}
              size="sm"
              aria-pressed={group === value}
              disabled={busy}
              onClick={() => {
                if (value !== group) {
                  setPage(undefined)
                  setSelected(value)
                }
              }}
            >
              {labels[value]}
              {visible && page?.counts && (
                <span className="text-xs tabular-nums text-muted-foreground">
                  {page.counts[value]}
                </span>
              )}
            </Button>
          ))}
        </div>
      )}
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
            {t('projectAssistant.workEmpty', 'No work in this group.')}
          </AssistantEmpty>
        )}
        <ul className="divide-y divide-border">
          {page?.items.map((item) => (
            <PersonalWorkRow
              key={item.itemKey}
              item={item}
              disabled={busy}
              update={(action) => void update(item, action)}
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
