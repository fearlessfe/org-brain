import { ArrowUpRight, ChevronLeft, ChevronRight, Search } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ContextCategorySchema,
  type VisibleMemoryInput,
  type VisibleMemoryItem,
  type VisibleMemoryPage
} from '@orca-cloud/project-assistant-contract'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import {
  connectionError,
  safely,
  type AssistantState,
  type Resource
} from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { escapeRegex } from '../../../../shared/text/regex-escaping'
import { contextCategory } from './AssistantContext'
import { AssistantEmpty, AssistantResource } from './AssistantFeedback'
import { useDelayedBusy } from './use-repository-row-actions'

type Props = {
  store: ProjectAssistantStore
  state: AssistantState
  active: boolean
  onOpen: (item: VisibleMemoryItem, showSource?: boolean) => Promise<'stale' | void>
}

type SearchState = Pick<VisibleMemoryInput, 'query' | 'category' | 'projectId'> & {
  cursors: string[]
}

export function OrganizationMemoryPage(props: Props) {
  const session = props.state.session
  if (session.kind !== 'ready' || session.value.kind !== 'signed-in') {
    return null
  }
  return <MemorySearch key={session.value.subject} {...props} />
}

function memoryText(text: string, query: string) {
  if (!query) {
    return text
  }
  const match = new RegExp(escapeRegex(query), 'iu').exec(text)
  if (!match) {
    return text
  }
  return (
    <>
      {text.slice(0, match.index)}
      <mark className="rounded-sm bg-annotation-highlight/30 text-foreground">{match[0]}</mark>
      {text.slice(match.index + match[0].length)}
    </>
  )
}

function MemorySearch({ store, state, active, onOpen }: Props) {
  const t = useTranslate()
  const [draft, setDraft] = useState('')
  const [search, setSearch] = useState<SearchState>({ query: '', cursors: [] })
  const [results, setResults] = useState<Resource<VisibleMemoryPage>>({ kind: 'idle' })
  const [opening, setOpening] = useState(false)
  const viewport = useRef<HTMLDivElement>(null)
  const scroll = useRef(0)
  const loading = results.kind === 'loading'
  const showLoading = useDelayedBusy(loading)
  const projects =
    state.projects.kind === 'ready'
      ? state.projects.value.items.filter((project) => project.status === 'active')
      : []
  const selected = projects.find((project) => project.id === search.projectId)

  useEffect(() => {
    if (!active) {
      setResults({ kind: 'idle' })
      return
    }
    const { cursors, ...filters } = search
    let generation = 0
    function refresh() {
      const request = ++generation
      setResults({ kind: 'loading' })
      void safely(() => store.searchVisibleMemory({ ...filters, cursor: cursors.at(-1) })).then(
        (result) => {
          if (request === generation) {
            setResults(result.kind === 'ok' ? { kind: 'ready', value: result.value } : result)
          }
        }
      )
    }
    refresh()
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    return () => {
      generation++
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
    }
  }, [
    active,
    search,
    store,
    state.projects,
    state.context,
    state.conversations,
    state.subscriptionError
  ])

  useLayoutEffect(() => {
    if (results.kind === 'ready' && viewport.current) {
      viewport.current.scrollTop = scroll.current
    }
  }, [results])

  if (!active) {
    return null
  }
  const update = (next: Partial<SearchState>) => {
    scroll.current = 0
    setSearch({ ...search, query: draft.trim(), cursors: [], ...next })
  }
  const open = (item: VisibleMemoryItem, showSource?: boolean) => {
    if (opening) {
      return
    }
    const current = store.captureWorkspacePage()
    setOpening(true)
    void onOpen(item, showSource)
      .then((result) => {
        if (result === 'stale' && current()) {
          scroll.current = 0
          setResults({ kind: 'loading' })
          setSearch((previous) => ({ ...previous, cursors: [] }))
        }
      })
      .catch(() => {
        if (current()) {
          setResults({ kind: 'error', error: connectionError })
        }
      })
      .finally(() => setOpening(false))
  }
  const label = t('projectAssistant.organizationMemory', 'Organization memory')
  const placeholder = t('projectAssistant.memorySearchHint', 'Search saved project context')
  const allProjects = t('projectAssistant.memoryAllProjects', 'All projects')
  return (
    <section
      className="mx-auto flex h-full min-h-0 w-full max-w-4xl flex-1 flex-col gap-4 px-2 pt-3 sm:px-6"
      aria-label={label}
    >
      <header className="space-y-1">
        <h2 className="text-lg font-semibold">{label}</h2>
        <p className="text-sm text-muted-foreground">
          {t(
            'projectAssistant.memorySearchScope',
            'Current entries from active projects you can access. Searches stay out of team conversations.'
          )}
        </p>
      </header>
      <form
        className="flex flex-wrap items-center gap-2"
        role="search"
        onSubmit={(event) => {
          event.preventDefault()
          update({})
        }}
      >
        <Input
          type="search"
          className="min-w-32 flex-1"
          aria-label={placeholder}
          placeholder={placeholder}
          value={draft}
          maxLength={256}
          onChange={(event) => setDraft(event.target.value)}
        />
        <Select
          value={search.projectId ?? 'all'}
          onValueChange={(value) => {
            if (value === 'more') {
              void store.loadProjects(true)
              return
            }
            update({ projectId: projects.find((project) => project.id === value)?.id })
          }}
        >
          <SelectTrigger aria-label={allProjects} className="max-w-52">
            <SelectValue>
              {selected?.name ??
                (search.projectId
                  ? t('projectAssistant.selectWorkspace', 'Select workspace')
                  : allProjects)}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{allProjects}</SelectItem>
            {projects.map((project) => (
              <SelectItem key={project.id} value={project.id}>
                {project.name}
              </SelectItem>
            ))}
            {state.projects.kind === 'ready' && state.projects.value.nextCursor && (
              <SelectItem value="more">{t('projectAssistant.loadMore', 'Load more')}</SelectItem>
            )}
          </SelectContent>
        </Select>
        <Select
          value={search.category ?? 'all'}
          onValueChange={(value) =>
            update({
              category: ContextCategorySchema.options.find((category) => category === value)
            })
          }
        >
          <SelectTrigger aria-label={t('projectAssistant.category', 'Category')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">
              {t('projectAssistant.memoryAllCategories', 'All categories')}
            </SelectItem>
            {ContextCategorySchema.options.map((category) => (
              <SelectItem key={category} value={category}>
                {contextCategory(category, t)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button type="submit" disabled={loading}>
          <Search />
          {t('projectAssistant.memorySearch', 'Search')}
        </Button>
      </form>
      <div
        ref={viewport}
        className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek pb-4"
        aria-busy={loading}
        onScroll={(event) => {
          if (results.kind === 'ready') {
            scroll.current = event.currentTarget.scrollTop
          }
        }}
      >
        {(!loading || showLoading) && (
          <AssistantResource resource={results} retry={() => update({})}>
            {({ items, nextCursor }) => (
              <>
                {items.length === 0 && (
                  <AssistantEmpty>
                    {t(
                      'projectAssistant.memoryNoResults',
                      'No matching entries in the projects you can access.'
                    )}
                  </AssistantEmpty>
                )}
                {Array.from(
                  Map.groupBy(items, (item) => item.projectId),
                  ([projectId, group]) => (
                    <section key={projectId} className="mb-5">
                      <header className="flex flex-wrap items-center gap-2 border-b border-border py-2">
                        <h3 className="min-w-0 break-words text-sm font-semibold">
                          {group[0].projectName}
                        </h3>
                        <span className="text-xs text-muted-foreground">
                          {t('projectAssistant.contextVersion', 'Context version {{version}}', {
                            version: group[0].version
                          })}
                        </span>
                        <Button
                          className="ml-auto"
                          size="xs"
                          variant="ghost"
                          disabled={opening}
                          onClick={() => open(group[0])}
                        >
                          {t('projectAssistant.memoryOpenProject', 'Open project context')}
                          <ArrowUpRight className="size-3.5" />
                        </Button>
                      </header>
                      <ul className="divide-y divide-border">
                        {group.map((item) => (
                          <li key={item.entry.id} className="space-y-1.5 py-3">
                            <div className="flex flex-wrap items-center gap-2">
                              <Badge variant="secondary">
                                {contextCategory(item.entry.category, t)}
                              </Badge>
                              {item.entry.source.kind === 'manual' ? (
                                <span className="text-xs text-muted-foreground">
                                  {t('projectAssistant.manual', 'Manually entered')}
                                </span>
                              ) : (
                                <Button
                                  variant="link"
                                  size="xs"
                                  disabled={opening}
                                  onClick={() => open(item, true)}
                                >
                                  {item.entry.source.kind === 'message'
                                    ? t('projectAssistant.viewMessageSource', 'View source message')
                                    : t(
                                        'projectAssistant.memoryPlanVersion',
                                        'View source plan v{{version}}',
                                        { version: item.entry.source.version }
                                      )}
                                </Button>
                              )}
                            </div>
                            <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">
                              {memoryText(item.entry.text, search.query)}
                            </p>
                          </li>
                        ))}
                      </ul>
                    </section>
                  )
                )}
                {(search.cursors.length > 0 || nextCursor) && (
                  <div className="flex items-center justify-between gap-2 py-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!search.cursors.length}
                      onClick={() =>
                        update({ query: search.query, cursors: search.cursors.slice(0, -1) })
                      }
                    >
                      <ChevronLeft />
                      {t('projectAssistant.memoryPrevious', 'Previous')}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!nextCursor}
                      onClick={() =>
                        nextCursor &&
                        update({ query: search.query, cursors: [...search.cursors, nextCursor] })
                      }
                    >
                      {t('projectAssistant.memoryNext', 'Next')}
                      <ChevronRight />
                    </Button>
                  </div>
                )}
              </>
            )}
          </AssistantResource>
        )}
      </div>
    </section>
  )
}
