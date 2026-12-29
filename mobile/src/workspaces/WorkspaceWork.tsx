import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { ClipboardCheck, Undo2 } from 'lucide-react-native'
import { useEffect, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import type { OperationOutput } from '@orca-cloud/project-assistant-contract'
import { ListGroup, ListRow, LIST_LEADING_INSET, SectionHeader } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { QueryFeedback, useWorkspaceStyles } from './WorkspaceControls'
import { HubFilters, HubResults, HubScreen, useProjectFilter, type HubProps } from './WorkspaceHub'
import { WorkspaceTask } from './WorkspaceTask'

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
        throw new Error(result.error.message)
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
    return (
      <WorkTarget
        {...props}
        itemKey={key}
        back={() => {
          open(undefined)
          void page.refetch()
        }}
      />
    )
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
  const target = useQuery({
    queryKey: ['work-target', itemKey],
    queryFn: async () => {
      const result = await bridge.resolveWorkTarget({ itemKey })
      if (result.kind === 'error' && result.error.code === 'not-found') {
        return null
      }
      if (result.kind === 'error') {
        throw new Error(result.error.message)
      }
      return result.value
    },
    gcTime: 0,
    refetchInterval: 15000
  })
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
          workItem={item}
        />
      ) : (
        <View style={styles.stack}>
          <QueryFeedback query={target} />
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
