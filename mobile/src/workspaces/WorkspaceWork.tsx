import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { ClipboardCheck, TriangleAlert, Clock3 } from 'lucide-react-native'
import { useEffect, useState, type ReactNode } from 'react'
import { ScrollView, Text, View } from 'react-native'
import type {
  OperationOutput,
  WorkGroup,
  PersonalWorkItem
} from '@orca-cloud/project-assistant-contract'
import { ListGroup, ListRow, LIST_LEADING_INSET, SectionHeader } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { AssistantClientError } from '../../../src/main/project-assistant/client-protocol'
import {
  workLabels,
  workGroups,
  workGroupNames,
  workRefreshDelay
} from '../../../src/shared/project-assistant-work'
import { MobileSegmentedControl } from '../components/controls/MobileSegmentedControl'
import { WorkTiming } from './WorkTiming'
import { WorkspaceLocalDispatchCard } from './WorkspaceLocalDispatchCard'
import { valueOf } from './workspace-service'
import { useInspectionDraft } from './TaskActivity'
import { Action, QueryFeedback, useWorkspaceStyles } from './WorkspaceControls'
import { HubFilters, HubResults, HubScreen, useProjectFilter, type HubProps } from './WorkspaceHub'
import { WorkspaceTask, type WorkReceipt } from './WorkspaceTask'

type Props = HubProps & { activity?: boolean; subject: string; apiOrigin: string }
type Cursor = NonNullable<OperationOutput<'listMyWork'>['nextCursor']>
class ExpiredCursor extends Error {}

export function WorkspaceWork(props: Props) {
  const { bridge, back } = props
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useWorkspaceStyles()
  const { projectId, select } = useProjectFilter(props.projects)
  const [selected, setSelected] = useState<WorkGroup>('action')
  const group = props.activity ? selected : undefined
  const names = workGroupNames(t)
  const [key, open] = useState<string>()
  const cache = useQueryClient()
  const page = useInfiniteQuery({
    queryKey: ['my-work', projectId, group],
    enabled: !key,
    initialPageParam: undefined,
    queryFn: async ({ pageParam }: { pageParam?: Cursor }) => {
      const result = await bridge.listMyWork({ projectId, group, cursor: pageParam })
      if (
        pageParam &&
        result.kind === 'error' &&
        ['cursor-expired', 'invalid-input'].includes(result.error.code)
      ) {
        throw new ExpiredCursor()
      }
      if (result.kind === 'error') {
        if (group && result.error.code === 'invalid-input') {
          void cache.invalidateQueries({ queryKey: ['work-capabilities'] })
        }
        throw new AssistantClientError(result.error)
      }
      if (Boolean(result.value.counts) !== Boolean(group)) {
        void cache.invalidateQueries({ queryKey: ['work-capabilities'] })
      }
      return result.value
    },
    getNextPageParam: (p) => p.nextCursor ?? undefined,
    retry: false,
    refetchInterval: (query) => workRefreshDelay(query.state.data?.pages[0]),
    gcTime: 0
  })
  useEffect(() => {
    if (page.error instanceof ExpiredCursor) {
      void cache.resetQueries({ queryKey: ['my-work', projectId, group] })
    }
  }, [cache, page.error, projectId, group])
  const title = t('projectAssistant.myWork', 'My work')
  if (key) {
    return (
      <WorkTarget
        {...props}
        key={key}
        itemKey={key}
        back={() => open((current) => (current === key ? undefined : current))}
      />
    )
  }
  const first = page.isSuccess ? page.data.pages[0] : undefined
  const counts = first?.counts
  const showGroups = first ? Boolean(counts) : props.activity
  const items = new Map(
    page.data?.pages.flatMap((p) => p.items).map((item) => [item.itemKey, item])
  )
  return (
    <HubScreen title={title} back={back} refresh={() => void page.refetch()}>
      <ScrollView contentContainerStyle={styles.stack}>
        <HubFilters {...props} projectId={projectId} select={select} />
        {showGroups && (
          <MobileSegmentedControl
            tabs
            largeTargets
            onSheet
            scrollWhenCrowded
            selected={group}
            onSelect={setSelected}
            segments={workGroups.map((value) => ({
              value,
              label: counts ? names[value] + ' ' + counts[value] : names[value]
            }))}
          />
        )}
        <HubResults
          page={page}
          empty={
            !items.size ? t('projectAssistant.workEmpty', 'No work in this group.') : undefined
          }
        >
          <View>
            <SectionHeader
              first
              title={group && showGroups ? names[group] : title}
              count={page.data?.pages[0]?.total}
            />
            <ListGroup separatorInset={LIST_LEADING_INSET}>
              {Array.from(items.values(), (item) => {
                const { status, title: label, details, risk } = workLabels(item, t)
                const Icon = risk ? TriangleAlert : item.group === 'later' ? Clock3 : ClipboardCheck
                const unread =
                  item.stateRevision !== undefined && !item.seenAt
                    ? t('projectAssistant.workUnread', 'Unread')
                    : null
                const subtitle = [unread, status === label ? null : status, item.project.name]
                  .filter(Boolean)
                  .join(' · ')
                return (
                  <ListRow
                    key={item.itemKey}
                    title={label}
                    accessibilityLabel={[label, subtitle, details, risk].filter(Boolean).join(', ')}
                    wrapTitle
                    emphasis="content"
                    leading={<Icon size={20} color={colors.textSecondary} />}
                    leadingAlign="firstLine"
                    subtitle={subtitle}
                    detail={
                      <Text style={styles.meta}>{[details, risk].filter(Boolean).join('\n')}</Text>
                    }
                    navigates
                    onPress={() => open(item.itemKey)}
                  />
                )
              })}
            </ListGroup>
          </View>
        </HubResults>
      </ScrollView>
    </HubScreen>
  )
}

function WorkTarget({ bridge, subject, apiOrigin, itemKey, back }: Props & { itemKey: string }) {
  const t = useMobileTranslation()
  const styles = useWorkspaceStyles()
  const draft = useInspectionDraft()
  const [receipt, complete] = useState<WorkReceipt & { version: number; revision?: number }>()
  const target = useQuery({
    queryKey: ['work-target', itemKey],
    enabled: !receipt,
    queryFn: async () => {
      const result = await bridge.resolveWorkTarget({ itemKey })
      if (result.kind === 'error' && result.error.code === 'not-found') {
        return null
      }
      if (result.kind === 'error') {
        throw new AssistantClientError(result.error)
      }
      return result.value
    },
    gcTime: 0,
    refetchInterval: 15000
  })
  if (receipt) {
    const title =
      receipt.kind === 'updated'
        ? t('home.workspaceStage.' + receipt.stage, receipt.stage)
        : receipt.kind === 'accepted'
          ? t('projectAssistant.workAccepted', 'Delivery accepted')
          : receipt.kind === 'returned'
            ? t('projectAssistant.workSentBack', 'Returned for rework')
            : receipt.revision
              ? t('projectAssistant.workStarted', 'Rework started')
              : t('projectAssistant.workBegan', 'Work started')
    return (
      <HubScreen title={t('projectAssistant.myWork', 'My work')} back={back}>
        <ScrollView contentContainerStyle={styles.stack}>
          <View style={styles.panel}>
            <Text accessibilityLiveRegion="polite" style={styles.title}>
              {title}
            </Text>
            <Text style={styles.meta}>
              {receipt.revision
                ? t('projectAssistant.workSubmission', 'v{{version}} · Submission #{{revision}}', {
                    version: receipt.version,
                    revision: receipt.revision
                  })
                : 'v' + receipt.version}
            </Text>
            {receipt.kind === 'returned' && receipt.executor && (
              <Text style={styles.body}>
                {t('projectAssistant.workNextExecutor', 'Assigned to {{name}} for rework.', {
                  name: receipt.executor
                })}
              </Text>
            )}
          </View>
          <Action
            primary
            label={t('projectAssistant.backToWork', 'Back to my work')}
            onPress={back}
          />
        </ScrollView>
      </HubScreen>
    )
  }
  const resolved = target.isSuccess ? target.data : null
  const item = resolved?.item
  const timing = item && item.stateRevision !== undefined && (
    <WorkTiming item={item} bridge={bridge} back={back} />
  )
  return (
    <HubScreen
      title={item ? workLabels(item, t).title : t('projectAssistant.myWork', 'My work')}
      subtitle={item?.project.name}
      back={back}
    >
      {resolved && item ? (
        'currentVersion' in item ? (
          <WorkspaceTask
            bridge={bridge}
            subject={subject}
            apiOrigin={apiOrigin}
            project={resolved.project}
            plan={{
              id: item.target.planId,
              title: item.title,
              currentVersion: item.currentVersion
            }}
            target={{
              item,
              timing,
              draft,
              complete: (result) =>
                complete({
                  ...result,
                  version: item.target.version,
                  revision: item.target.submission
                })
            }}
          />
        ) : 'dispatchId' in item.target ? (
          <DispatchDetail
            bridge={bridge}
            apiOrigin={apiOrigin}
            subject={subject}
            projectId={item.project.id}
            dispatchId={item.target.dispatchId}
            timing={timing}
          />
        ) : (
          <View style={styles.stack}>
            {timing}
            <Text style={styles.body}>
              {t(
                'projectAssistant.workDesktop',
                'Open this request in My work on a supported desktop.'
              )}
            </Text>
          </View>
        )
      ) : (
        <View style={styles.stack}>
          <QueryFeedback draftRetained={!!draft[0]} query={target} />
          {target.isSuccess && (
            <Text style={styles.meta}>
              {t(
                'projectAssistant.workUnavailable',
                'This item has been handled or is no longer available.'
              )}
            </Text>
          )}
        </View>
      )}
    </HubScreen>
  )
}

function DispatchDetail({
  bridge,
  subject,
  apiOrigin,
  projectId,
  dispatchId,
  timing
}: Pick<Props, 'bridge' | 'subject' | 'apiOrigin'> & {
  projectId: PersonalWorkItem['project']['id']
  dispatchId: string
  timing: ReactNode
}) {
  const styles = useWorkspaceStyles()
  const result = useQuery({
    queryKey: ['work-dispatch', projectId, dispatchId],
    queryFn: () => valueOf(bridge.getLocalDispatch({ projectId, dispatchId })),
    gcTime: 0,
    refetchInterval: 5000
  })
  return (
    <ScrollView contentContainerStyle={styles.stack}>
      <QueryFeedback query={result} />
      {result.isSuccess && timing}
      {result.isSuccess && (
        <WorkspaceLocalDispatchCard
          bridge={bridge}
          dispatch={result.data.dispatch}
          viewerSubject={subject}
          apiOrigin={apiOrigin}
          writable
        />
      )}
    </ScrollView>
  )
}
