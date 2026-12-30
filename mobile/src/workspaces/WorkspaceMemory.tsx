import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { BookOpen, Tags } from 'lucide-react-native'
import { useEffect, useRef, useState } from 'react'
import { ScrollView, Text, View, type ScrollViewInstance } from 'react-native'
import {
  ContextCategorySchema,
  type VisibleMemoryItem,
  type ProjectId,
  type ProjectAssistantBridge,
  type OperationOutput
} from '@orca-cloud/project-assistant-contract'
import { escapeRegex } from '../../../src/shared/text/regex-escaping'
import { MobileSearchField } from '../components/controls/MobileSearchField'
import { ListGroup, ListRow } from '../components/list/ListGroup'
import { PickerModal } from '../components/sheets/PickerModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { QueryFeedback, useWorkspaceStyles } from './WorkspaceControls'
import { HubFilters, HubResults, HubScreen, useProjectFilter, type HubProps } from './WorkspaceHub'
import { ContextEntries } from './WorkspaceContext'
import { WorkspaceMessageImages } from './WorkspaceMessageImages'
import { valueOf } from './workspace-service'

type Cursor = NonNullable<OperationOutput<'listProjects'>['nextCursor']>
const firstPage: Cursor[] = []
type Category = VisibleMemoryItem['entry']['category']
type Destination = { item: VisibleMemoryItem; source: boolean }

function highlight(text: string, query: string) {
  const match = query && new RegExp(escapeRegex(query), 'iu').exec(text)
  if (!match) {
    return text
  }
  return (
    <>
      {text.slice(0, match.index)}
      <Text style={{ fontWeight: 'bold' }}>{match[0]}</Text>
      {text.slice(match.index + match[0].length)}
    </>
  )
}

export function WorkspaceMemory(props: HubProps) {
  const { bridge, back } = props
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useWorkspaceStyles()
  const { projectId, select } = useProjectFilter(props.projects)
  const [category, setCategory] = useState<Category>()
  const [picker, setPicker] = useState(false)
  const [draft, setDraft] = useState('')
  const [query, search] = useState('')
  useEffect(() => {
    if (draft.trim() === query) {
      return
    }
    const timer = setTimeout(() => search(draft.trim()), 350)
    return () => clearTimeout(timer)
  }, [draft, query])
  const [destination, open] = useState<Destination>()
  const scroll = useRef<ScrollViewInstance>(null)
  const page = useInfiniteQuery({
    queryKey: ['visible-memory', projectId, category, query],
    enabled: !destination,
    initialPageParam: firstPage,
    queryFn: ({ pageParam }) =>
      valueOf(bridge.searchVisibleMemory({ projectId, category, query, cursor: pageParam.at(-1) })),
    getNextPageParam: (p, _, cursors) => (p.nextCursor ? [...cursors, p.nextCursor] : undefined),
    getPreviousPageParam: (_, _pages, cursors) =>
      cursors.length ? cursors.slice(0, -1) : undefined,
    maxPages: 1,
    refetchInterval: 15000,
    gcTime: 0
  })
  const position = page.data?.pageParams[0]
  useEffect(() => {
    scroll.current?.scrollTo({ y: 0, animated: false })
  }, [position, projectId, category, query])
  if (destination) {
    return <MemoryDetail bridge={bridge} destination={destination} back={() => open(undefined)} />
  }
  const labels = {
    goal: t('projectAssistant.goal', 'Goal'),
    background: t('projectAssistant.background', 'Background'),
    constraint: t('projectAssistant.constraint', 'Constraint'),
    decision: t('projectAssistant.decision', 'Decision'),
    'open-question': t('projectAssistant.openQuestion', 'Open question')
  }
  const all = t('projectAssistant.memoryAllCategories', 'All categories')
  const hint = t('projectAssistant.memorySearchHint', 'Search saved project context')
  const groups = new Map<ProjectId, VisibleMemoryItem[]>()
  for (const item of page.data?.pages[0].items ?? []) {
    const group = groups.get(item.projectId) ?? []
    group.push(item)
    groups.set(item.projectId, group)
  }
  const submit = () => (draft.trim() === query ? void page.refetch() : search(draft.trim()))
  return (
    <HubScreen
      title={t('projectAssistant.organizationMemory', 'Organization memory')}
      back={back}
      refresh={submit}
    >
      <ScrollView
        ref={scroll}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.stack}
      >
        <MobileSearchField
          value={draft}
          onChangeText={(value) => {
            setDraft(value.slice(0, 256))
            if (!value) {
              search('')
            }
          }}
          placeholder={hint}
          accessibilityLabel={hint}
          onSubmitEditing={submit}
        />
        <HubFilters
          {...props}
          projectId={projectId}
          select={(id) => {
            select(id)
            search(draft.trim())
          }}
        >
          <ListRow
            leading={<Tags size={18} color={colors.textSecondary} />}
            title={category ? labels[category] : all}
            picker
            onPress={() => setPicker(true)}
          />
        </HubFilters>
        <PickerModal
          visible={picker}
          title={t('projectAssistant.category', 'Category')}
          selected={category ?? ''}
          options={[
            { value: '', label: all },
            ...ContextCategorySchema.options.map((value) => ({ value, label: labels[value] }))
          ]}
          onSelect={(value) => {
            setCategory(ContextCategorySchema.options.find((c) => c === value))
            search(draft.trim())
          }}
          onClose={() => setPicker(false)}
        />
        <Text style={styles.meta}>
          {t(
            'projectAssistant.memorySearchScope',
            'Current entries from active projects you can access. Searches stay out of team conversations.'
          )}
        </Text>
        <HubResults
          page={page}
          paged
          empty={
            !groups.size
              ? t(
                  'projectAssistant.memoryNoResults',
                  'No matching entries in the projects you can access.'
                )
              : undefined
          }
        >
          {Array.from(groups, ([id, items]) => {
            const first = items[0]
            return (
              <ListGroup key={id}>
                <ListRow
                  leading={<BookOpen size={18} color={colors.textSecondary} />}
                  title={first.projectName}
                  emphasis="content"
                  value={t('projectAssistant.contextVersion', 'Context version {{version}}', {
                    version: first.version
                  })}
                  navigates
                  onPress={() => open({ item: first, source: false })}
                />
                {items.map((item) => {
                  const { entry } = item
                  const source = entry.source
                  const link =
                    source.kind === 'manual'
                      ? t('projectAssistant.manual', 'Manually entered')
                      : source.kind === 'message'
                        ? t('projectAssistant.viewMessageSource', 'View source message')
                        : t('projectAssistant.memoryPlanVersion', 'View source plan v{{version}}', {
                            version: source.version
                          })
                  return (
                    <ListRow
                      key={entry.id}
                      title={labels[entry.category] + ' · ' + link}
                      wrapTitle
                      detail={<Text style={styles.body}>{highlight(entry.text, query)}</Text>}
                      accessibilityLabel={[labels[entry.category], link, entry.text].join(', ')}
                      navigates={source.kind !== 'manual'}
                      onPress={
                        source.kind === 'manual' ? undefined : () => open({ item, source: true })
                      }
                    />
                  )
                })}
              </ListGroup>
            )
          })}
        </HubResults>
      </ScrollView>
    </HubScreen>
  )
}

async function readMemory(bridge: ProjectAssistantBridge, { item, source }: Destination) {
  const { projectId, entry } = item
  let cursor: Cursor | undefined
  for (;;) {
    const projects = await valueOf(bridge.listProjects({ cursor, limit: 100 }))
    const project = projects.items.find((p) => p.id === projectId)
    if (project?.status === 'active') {
      break
    }
    if (project || !projects.nextCursor) {
      return null
    }
    cursor = projects.nextCursor
  }
  const context = await valueOf(bridge.getContext({ projectId }))
  const current = context.entries.find((e) => e.id === entry.id)
  if (
    context.projectId !== projectId ||
    context.version !== item.version ||
    !current ||
    current.text !== entry.text ||
    current.category !== entry.category ||
    JSON.stringify(current.source) !== JSON.stringify(entry.source)
  ) {
    return null
  }
  if (!source || current.source.kind === 'manual') {
    return { context }
  }
  if (current.source.kind === 'message') {
    const message = await valueOf(bridge.getMessage({ messageId: current.source.messageId }))
    return message.id === current.source.messageId ? { message } : null
  }
  const { planId, version, section } = current.source
  const plan = await valueOf(bridge.getPlanVersion({ planId, version }))
  return plan.projectId === projectId && plan.planId === planId && plan.version === version
    ? { plan, section }
    : null
}

function MemoryDetail({
  bridge,
  destination,
  back
}: {
  bridge: ProjectAssistantBridge
  destination: Destination
  back: () => void
}) {
  const styles = useWorkspaceStyles()
  const t = useMobileTranslation()
  const { item, source } = destination
  const detail = useQuery({
    queryKey: ['memory-detail', item.projectId, item.version, item.entry.id, source],
    queryFn: () => readMemory(bridge, destination),
    retry: false,
    refetchInterval: 15000,
    gcTime: 0
  })
  const data = detail.isSuccess ? detail.data : null
  const title = !source
    ? t('projectAssistant.context', 'Context')
    : item.entry.source.kind === 'plan'
      ? t('projectAssistant.memoryPlanVersion', 'View source plan v{{version}}', {
          version: item.entry.source.version
        })
      : t('projectAssistant.viewMessageSource', 'View source message')
  return (
    <HubScreen title={title} subtitle={item.projectName} back={back}>
      <ScrollView contentContainerStyle={styles.stack}>
        <QueryFeedback query={detail} />
        {detail.isSuccess && !data && (
          <Text style={styles.meta}>
            {t(
              'projectAssistant.memoryUnavailable',
              'This entry changed or is no longer available.'
            )}
          </Text>
        )}
        {data?.context && <ContextEntries entries={data.context.entries} />}
        {data?.message && (
          <View style={styles.panel}>
            <Text style={styles.meta}>{new Date(data.message.createdAt).toLocaleString()}</Text>
            {data.message.images && (
              <WorkspaceMessageImages bridge={bridge} images={data.message.images} />
            )}
            <Text selectable style={styles.body}>
              {data.message.text}
            </Text>
          </View>
        )}
        {data?.plan && (
          <View style={styles.panel}>
            <Text style={styles.meta}>{data.section}</Text>
            <Text selectable style={styles.body}>
              {data.plan.markdown}
            </Text>
          </View>
        )}
      </ScrollView>
    </HubScreen>
  )
}
