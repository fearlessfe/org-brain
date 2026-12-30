import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { ClipboardCheck, Undo2 } from 'lucide-react-native'
import { useEffect, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import type { OperationOutput } from '@orca-cloud/project-assistant-contract'
import { ListGroup, ListRow, LIST_LEADING_INSET, SectionHeader } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { AssistantClientError } from '../../../src/main/project-assistant/client-protocol'
import { useInspectionDraft } from './TaskActivity'
import { Action, QueryFeedback, useWorkspaceStyles } from './WorkspaceControls'
import { HubFilters, HubResults, HubScreen, useProjectFilter, type HubProps } from './WorkspaceHub'
import { WorkspaceTask, type WorkReceipt } from './WorkspaceTask'

type Props = HubProps & { subject: string; apiOrigin: string }
type Cursor = NonNullable<OperationOutput<'listMyWork'>['nextCursor']>
class ExpiredCursor extends Error {}

export function WorkspaceWork(props: Props) {
  const { bridge, back } = props
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useWorkspaceStyles()
  const { projectId, select } = useProjectFilter(props.projects)
  const [key, open] = useState<string>()
  const cache = useQueryClient()
  const page = useInfiniteQuery({
    queryKey: ['my-work', projectId],
    enabled: !key,
    initialPageParam: undefined,
    queryFn: async ({ pageParam }: { pageParam?: Cursor }) => {
      const result = await bridge.listMyWork({ projectId, cursor: pageParam })
      if (
        pageParam &&
        result.kind === 'error' &&
        ['cursor-expired', 'invalid-input'].includes(result.error.code)
      ) {
        throw new ExpiredCursor()
      }
      if (result.kind === 'error') {
        throw new AssistantClientError(result.error)
      }
      return result.value
    },
    getNextPageParam: (p) => p.nextCursor ?? undefined,
    retry: false,
    refetchInterval: 15000,
    gcTime: 0
  })
  useEffect(() => {
    if (page.error instanceof ExpiredCursor) {
      void cache.resetQueries({ queryKey: ['my-work', projectId] })
    }
  }, [cache, page.error, projectId])
  const title = t('projectAssistant.myWork', 'My work')
  if (key) {
    return <WorkTarget {...props} key={key} itemKey={key} back={() => open(undefined)} />
  }
  const items = new Map(
    page.data?.pages.flatMap((p) => p.items).map((item) => [item.itemKey, item])
  )
  return (
    <HubScreen title={title} back={back} refresh={() => void page.refetch()}>
      <ScrollView contentContainerStyle={styles.stack}>
        <HubFilters {...props} projectId={projectId} select={select} />
        <HubResults
          page={page}
          empty={
            !items.size
              ? t('projectAssistant.workEmpty', 'No submissions to review or tasks to rework.')
              : undefined
          }
        >
          <View>
            <SectionHeader first title={title} count={page.data?.pages[0]?.total} />
            <ListGroup separatorInset={LIST_LEADING_INSET}>
              {Array.from(items.values(), (item) => {
                const inspect = item.kind === 'inspect-submission'
                const Icon = inspect ? ClipboardCheck : Undo2
                const status = inspect
                  ? t('projectAssistant.workPending', 'Awaiting review')
                  : t('projectAssistant.workReturned', 'Needs rework')
                const revision = t(
                  'projectAssistant.workSubmission',
                  'v{{version}} · Submission #{{revision}}',
                  { version: item.target.version, revision: item.target.submission }
                )
                const latest =
                  item.currentVersion !== item.target.version
                    ? t('projectAssistant.workLatest', 'Latest version is v{{version}}', {
                        version: item.currentVersion
                      })
                    : null
                return (
                  <ListRow
                    key={item.itemKey}
                    title={item.title}
                    accessibilityLabel={[status, item.project.name, item.title, revision, latest]
                      .filter(Boolean)
                      .join(', ')}
                    wrapTitle
                    emphasis="content"
                    leading={<Icon size={20} color={colors.textSecondary} />}
                    leadingAlign="firstLine"
                    subtitle={status + ' · ' + item.project.name}
                    detail={
                      <Text style={styles.meta}>
                        {[revision, latest].filter(Boolean).join(' · ')}
                        {'\n'}
                        {new Date(item.enteredAt).toLocaleString()}
                      </Text>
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
  const [receipt, complete] = useState<WorkReceipt & { version: number; revision: number }>()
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
      receipt.kind === 'accepted'
        ? t('projectAssistant.workAccepted', 'Delivery accepted')
        : receipt.kind === 'returned'
          ? t('projectAssistant.workSentBack', 'Returned for rework')
          : t('projectAssistant.workStarted', 'Rework started')
    return (
      <HubScreen title={t('projectAssistant.myWork', 'My work')} back={back}>
        <ScrollView contentContainerStyle={styles.stack}>
          <View style={styles.panel}>
            <Text accessibilityLiveRegion="polite" style={styles.title}>
              {title}
            </Text>
            <Text style={styles.meta}>
              {t('projectAssistant.workSubmission', 'v{{version}} · Submission #{{revision}}', {
                version: receipt.version,
                revision: receipt.revision
              })}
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
  return (
    <HubScreen
      title={item?.title ?? t('projectAssistant.myWork', 'My work')}
      subtitle={item?.project.name}
      back={back}
    >
      {resolved && item ? (
        <WorkspaceTask
          bridge={bridge}
          subject={subject}
          apiOrigin={apiOrigin}
          project={resolved.project}
          plan={{ id: item.target.planId, title: item.title, currentVersion: item.currentVersion }}
          target={{
            item,
            draft,
            complete: (result) =>
              complete({
                ...result,
                version: item.target.version,
                revision: item.target.submission
              })
          }}
        />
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
