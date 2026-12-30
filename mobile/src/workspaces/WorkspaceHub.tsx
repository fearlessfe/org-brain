import { useQuery } from '@tanstack/react-query'
import { BookOpen, ChevronLeft, Folder, Inbox, RotateCw, TriangleAlert } from 'lucide-react-native'
import { useState, type ReactNode } from 'react'
import { Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import type {
  Project,
  ProjectAssistantBridge,
  ProjectId
} from '@orca-cloud/project-assistant-contract'
import { AssistantClientError } from '../../../src/main/project-assistant/client-protocol'
import { ListGroup, ListRow, LIST_LEADING_INSET } from '../components/list/ListGroup'
import { NavBar } from '../components/nav-bar/NavBar'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { PickerModal } from '../components/sheets/PickerModal'
import { homeListStylesSheet } from '../home/home-list-styles'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useBackClaim } from '../navigation/use-back-claim'
import { useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { Action, QueryFeedback, useWorkspaceStyles } from './WorkspaceControls'
import { valueOf } from './workspace-service'

export type HubPage = 'personalWork' | 'visibleMemory'

export function useHubCapabilities(bridge: ProjectAssistantBridge) {
  return useQuery({
    queryKey: ['work-capabilities'],
    queryFn: async () => {
      const result = await bridge.getWorkCapabilities({})
      if (result.kind === 'error') {
        if (result.error.code !== 'service-unavailable' && !result.error.retryable) {
          return null
        }
        throw new AssistantClientError(result.error)
      }
      return result.value
    },
    refetchInterval: 60_000
  })
}

export function HubLinks({
  bridge,
  features,
  open
}: {
  bridge: ProjectAssistantBridge
  features: Record<HubPage, boolean>
  open: (page: HubPage) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(homeListStylesSheet)
  const count = useQuery({
    queryKey: ['my-work-count'],
    queryFn: () => valueOf(bridge.listMyWork({ countOnly: true })),
    enabled: features.personalWork,
    refetchInterval: 15_000,
    gcTime: 0
  })
  const work = t('projectAssistant.myWork', 'My work')
  const risk = count.isSuccess && count.data.hasRisk
  const WorkIcon = risk ? TriangleAlert : Inbox
  const badge = count.isSuccess ? count.data.badgeCount : 0
  if (!features.personalWork && !features.visibleMemory) {
    return null
  }
  return (
    <ListGroup separatorInset={LIST_LEADING_INSET}>
      {features.personalWork && (
        <ListRow
          title={work}
          accessibilityLabel={[
            work,
            badge || null,
            risk ? t('projectAssistant.workRisk', 'Work risk flagged') : null
          ]
            .filter(Boolean)
            .join(', ')}
          leading={<WorkIcon size={20} color={colors.textPrimary} />}
          accessory={
            badge > 0 && (
              <View style={styles.countBadge}>
                <Text style={styles.countBadgeText}>{badge}</Text>
              </View>
            )
          }
          navigates
          onPress={() => open('personalWork')}
        />
      )}
      {features.visibleMemory && (
        <ListRow
          title={t('projectAssistant.organizationMemory', 'Organization memory')}
          leading={<BookOpen size={20} color={colors.textPrimary} />}
          navigates
          onPress={() => open('visibleMemory')}
        />
      )}
    </ListGroup>
  )
}

export function HubScreen({
  title,
  subtitle,
  back,
  refresh,
  children
}: {
  title: string
  subtitle?: string
  back: () => void
  refresh?: () => void
  children: ReactNode
}) {
  const styles = useWorkspaceStyles()
  const t = useMobileTranslation()
  useBackClaim(() => {
    back()
    return true
  })
  return (
    <SafeAreaView style={styles.page} edges={['bottom']}>
      <NavBar
        grouped
        title={title}
        subtitle={subtitle}
        leading={
          <NavBarButton
            icon={ChevronLeft}
            accessibilityLabel={t('common.back', 'Back')}
            onPress={back}
          />
        }
        trailing={
          refresh && (
            <NavBarButton
              icon={RotateCw}
              accessibilityLabel={t('projectAssistant.reload', 'Reload')}
              onPress={refresh}
            />
          )
        }
      />
      {children}
    </SafeAreaView>
  )
}

export type HubProps = {
  bridge: ProjectAssistantBridge
  projects: Project[]
  loadProjects?: () => void
  loadingProjects: boolean
  back: () => void
}

export function useProjectFilter(projects: Project[]) {
  const [selected, select] = useState<ProjectId>()
  const projectId = projects.find((p) => p.id === selected && p.status === 'active')?.id
  return { projectId, select }
}

export function HubFilters({
  projects,
  loadProjects,
  loadingProjects,
  projectId,
  select,
  children
}: Pick<HubProps, 'projects' | 'loadProjects' | 'loadingProjects'> & {
  projectId?: ProjectId
  select: (id?: ProjectId) => void
  children?: ReactNode
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const [open, setOpen] = useState(false)
  const all = t('projectAssistant.workAll', 'All workspaces')
  const label = t('projectAssistant.workFilter', 'Filter by workspace')
  const options = projects
    .filter((p) => p.status === 'active')
    .map((p) => ({ value: p.id, label: p.name }))
  return (
    <>
      <ListGroup>
        <ListRow
          leading={<Folder size={18} color={colors.textSecondary} />}
          title={options.find((p) => p.value === projectId)?.label ?? all}
          picker
          onPress={() => setOpen(true)}
        />
        {children}
      </ListGroup>
      <PickerModal
        visible={open}
        title={label}
        searchable={options.length > 8}
        selected={projectId ?? ''}
        options={[
          { value: '', label: all },
          ...options,
          ...(loadProjects
            ? [
                {
                  value: 'more',
                  label: t('projectAssistant.loadMore', 'Load more'),
                  disabled: loadingProjects
                }
              ]
            : [])
        ]}
        onSelect={(value) =>
          value === 'more'
            ? loadProjects?.()
            : select(options.find((p) => p.value === value)?.value)
        }
        onClose={() => setOpen(false)}
      />
    </>
  )
}

export function HubResults({
  page,
  empty,
  paged,
  children
}: {
  paged?: boolean
  page: {
    isPending: boolean
    error: Error | null
    refetch(): unknown
    hasNextPage: boolean
    hasPreviousPage: boolean
    fetchPreviousPage(): unknown
    isFetching: boolean
    fetchNextPage(): unknown
  }
  empty?: string
  children: ReactNode
}) {
  const t = useMobileTranslation()
  const styles = useWorkspaceStyles()
  return (
    <>
      <QueryFeedback query={page} />
      {!page.error && !page.isPending && (
        <>
          {empty ? <Text style={styles.meta}>{empty}</Text> : children}
          {(page.hasPreviousPage || page.hasNextPage) && (
            <View style={styles.row}>
              {page.hasPreviousPage && (
                <Action
                  label={t('projectAssistant.memoryPrevious', 'Previous page')}
                  disabled={page.isFetching}
                  onPress={() => void page.fetchPreviousPage()}
                />
              )}
              {page.hasNextPage && (
                <Action
                  label={
                    paged
                      ? t('projectAssistant.memoryNext', 'Next page')
                      : t('projectAssistant.loadMore', 'Load more')
                  }
                  disabled={page.isFetching}
                  onPress={() => void page.fetchNextPage()}
                />
              )}
            </View>
          )}
        </>
      )}
    </>
  )
}
