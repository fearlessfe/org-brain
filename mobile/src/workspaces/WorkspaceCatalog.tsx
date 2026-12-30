import { useLayoutEffect, useState } from 'react'
import { Animated, Text, View } from 'react-native'
import { Archive, CircleUserRound, Folder, FolderPlus, LogOut } from 'lucide-react-native'
import type { ProjectAssistantBridge } from '@orca-cloud/project-assistant-contract'
import { AssistantClientError } from '../../../src/main/project-assistant/client-protocol'
import { listWorkspaceProjects } from '../../../src/shared/project-assistant-repositories'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { ListGroup, ListRow, LIST_FACE_INSET, SectionHeader } from '../components/list/ListGroup'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import {
  MobileHomeTabHeader,
  MobileHomeTabTitle,
  useMobileHomeTabTitle
} from '../home/tabs/MobileHomeTabHeader'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { Action, QueryFeedback, useWorkspaceStyles } from './WorkspaceControls'
import { WorkspaceCreateSheet } from './WorkspaceCreateSheet'
import { useHostClient } from '../transport/connection/host-client-hooks'
import { useWorkspaceComputer } from './WorkspaceComputer'
import { preparePairedProject } from './device-execution-host-resolver'
import { HubLinks, useHubCapabilities, type HubPage } from './WorkspaceHub'
import { WorkspaceMemory } from './WorkspaceMemory'
import { WorkspaceWork } from './WorkspaceWork'
import { WorkspaceProject } from './WorkspaceProject'
import { useWorkspaceAction, useWorkspacePage } from './workspace-queries'
import { valueOf } from './workspace-service'

type Props = {
  bridge: ProjectAssistantBridge
  subject: string
  email: string
  apiOrigin: string
  onProjectOpenChange: (open: boolean) => void
}

export function WorkspaceCatalog({
  bridge,
  subject,
  email,
  apiOrigin,
  onProjectOpenChange
}: Props) {
  const styles = useWorkspaceStyles()
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const tabTitle = useMobileHomeTabTitle()
  const { computer } = useWorkspaceComputer()
  const { client, state } = useHostClient(computer?.id)
  const capabilities = useHubCapabilities(bridge)
  const [hub, setHub] = useState<HubPage | null>(null)
  const features = capabilities.data
  const activeHub = hub && features?.[hub] ? hub : null
  useLayoutEffect(() => {
    if (!activeHub) {
      setHub(null)
      return
    }
    onProjectOpenChange(true)
    return () => onProjectOpenChange(false)
  }, [activeHub, onProjectOpenChange])
  const [id, select] = useState<string | null>(null)
  const [sheet, setSheet] = useState<'create' | 'account' | null>(null)
  const page = useWorkspacePage(
    ['workspaces'],
    (cursor) => listWorkspaceProjects(bridge, { cursor }),
    15000
  )
  const action = useWorkspaceAction()
  const projects = page.data?.pages.flatMap((p) => p.items) ?? []
  const selected = projects.find((p) => p.id === id)
  if (selected) {
    return (
      <WorkspaceProject
        key={selected.id}
        project={selected}
        bridge={bridge}
        subject={subject}
        apiOrigin={apiOrigin}
        onOpenChange={onProjectOpenChange}
        back={() => select(null)}
      />
    )
  }
  if (activeHub) {
    const props = {
      bridge,
      projects:
        page.isSuccess ||
        (page.error instanceof AssistantClientError &&
          page.error.error.code === 'service-unavailable')
          ? projects
          : [],
      loadingProjects: page.isFetchingNextPage,
      loadProjects: page.hasNextPage ? () => void page.fetchNextPage() : undefined,
      back: () => setHub(null)
    }
    return activeHub === 'personalWork' ? (
      <WorkspaceWork
        {...props}
        activity={features?.workActivity}
        subject={subject}
        apiOrigin={apiOrigin}
      />
    ) : (
      <WorkspaceMemory {...props} />
    )
  }
  const groups = [
    {
      title: t('projectAssistant.projects', 'Projects'),
      icon: Folder,
      items: projects.filter((p) => p.status === 'active')
    },
    {
      title: t('projectAssistant.archived', 'Archived'),
      icon: Archive,
      items: projects.filter((p) => p.status === 'archived')
    }
  ]
  const title = t('home.cloudWorkspaces', 'Jiesheng')
  const create = t('projectAssistant.newWorkspace', 'New project')
  const account = t('projectAssistant.account', 'Jiesheng account')
  return (
    <>
      <MobileHomeTabHeader
        title={title}
        tabTitle={tabTitle}
        trailing={
          <>
            <NavBarButton
              icon={FolderPlus}
              accessibilityLabel={create}
              onPress={() => setSheet('create')}
            />
            <NavBarButton
              icon={CircleUserRound}
              accessibilityLabel={account}
              onPress={() => setSheet('account')}
            />
          </>
        }
      />
      <Animated.ScrollView {...tabTitle.scrollProps} contentContainerStyle={styles.grow}>
        <MobileHomeTabTitle title={title} tabTitle={tabTitle} />
        <View style={styles.list}>
          {capabilities.error && <QueryFeedback query={capabilities} />}
          {features && <HubLinks bridge={bridge} features={features} open={setHub} />}
          <QueryFeedback query={page} />
          {action.error && (
            <Text accessibilityRole="alert" style={styles.error}>
              {action.error.message}
            </Text>
          )}
          {groups.map(
            ({ title: label, icon: Icon, items }) =>
              items.length > 0 && (
                <View key={label}>
                  <SectionHeader
                    first
                    title={label}
                    count={page.hasNextPage ? undefined : items.length}
                  />
                  <ListGroup separatorInset={LIST_FACE_INSET}>
                    {items.map((p) => (
                      <ListRow
                        key={p.id}
                        title={p.name}
                        emphasis="content"
                        wrapTitle
                        titleLines={2}
                        subtitle={p.description || undefined}
                        subtitleLines={2}
                        accessibilityLabel={[
                          p.name,
                          p.description,
                          p.status === 'archived' && label
                        ]
                          .filter(Boolean)
                          .join(', ')}
                        leading={
                          <View style={styles.iconTile}>
                            <Icon size={19} color={colors.textPrimary} />
                          </View>
                        }
                        navigates
                        onPress={() => select(p.id)}
                      />
                    ))}
                  </ListGroup>
                </View>
              )
          )}
          {page.hasNextPage && (
            <Action
              label={t('projectAssistant.loadMore', 'Load more')}
              disabled={page.isFetchingNextPage}
              onPress={() => void page.fetchNextPage()}
            />
          )}
        </View>
        {page.isSuccess && projects.length === 0 && (
          <MobileStateView
            icon={Folder}
            title={t('projectAssistant.noProjects', 'No projects yet')}
            action={{ label: create, onPress: () => setSheet('create') }}
          />
        )}
      </Animated.ScrollView>
      <WorkspaceCreateSheet
        visible={sheet === 'create'}
        title={create}
        placeholder={t('projectAssistant.workspaceName', 'Project name')}
        onClose={() => setSheet(null)}
        create={async (name, requestId) => {
          const project = await valueOf(bridge.createProject({ name, requestId }))
          if (computer && client && state === 'connected') {
            // Desktop catalog sync retries offline or unavailable folders.
            void preparePairedProject(client, project.id, subject, apiOrigin, project.name).catch(
              () => {}
            )
          }
          select(project.id)
        }}
      />
      <ActionSheetModal
        visible={sheet === 'account'}
        centeredTitle
        title={account}
        subtitle={email}
        onClose={() => setSheet(null)}
        actions={[
          {
            icon: LogOut,
            label: t('projectAssistant.signOut', 'Sign out'),
            disabled: action.busy,
            closeBeforePress: true,
            onPress: () => void action.run('sign-out', () => valueOf(bridge.signOut({})))
          }
        ]}
      />
    </>
  )
}
