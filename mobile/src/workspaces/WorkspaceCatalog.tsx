import { useState } from 'react'
import { Animated, Text, View } from 'react-native'
import { CircleUserRound, Folder, FolderPlus, LogOut } from 'lucide-react-native'
import type { ProjectAssistantBridge } from '@orca-cloud/project-assistant-contract'
import { listWorkspaceProjects } from '../../../src/shared/project-assistant-repositories'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { ListGroup, ListRow, LIST_LEADING_INSET, SectionHeader } from '../components/list/ListGroup'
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
          <QueryFeedback query={page} />
          {action.error && (
            <Text accessibilityRole="alert" style={styles.error}>
              {action.error.message}
            </Text>
          )}
          {projects.length > 0 && (
            <View>
              <SectionHeader first title={t('projectAssistant.projects', 'Projects')} />
              <ListGroup separatorInset={LIST_LEADING_INSET}>
                {projects.map((p) => (
                  <ListRow
                    key={p.id}
                    title={p.name}
                    emphasis="content"
                    subtitle={p.description || undefined}
                    subtitleLines={1}
                    value={
                      p.status === 'archived'
                        ? t('projectAssistant.archived', 'Archived')
                        : undefined
                    }
                    leading={<Folder size={20} color={colors.textSecondary} />}
                    navigates
                    onPress={() => select(p.id)}
                  />
                ))}
              </ListGroup>
            </View>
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
