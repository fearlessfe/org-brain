import { useLayoutEffect, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import {
  Bot,
  ChevronLeft,
  ClipboardList,
  MessageCircle,
  Plug,
  SquarePen,
  UserRoundPlus
} from 'lucide-react-native'
import {
  isWorkspaceAgentConversation,
  type Conversation,
  type Plan,
  type Project,
  type ProjectAssistantBridge
} from '@orca-cloud/project-assistant-contract'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { MobileSegmentedControl } from '../components/controls/MobileSegmentedControl'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { ListGroup, ListRow, LIST_LEADING_INSET } from '../components/list/ListGroup'
import { NavBar } from '../components/nav-bar/NavBar'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useBackClaim } from '../navigation/use-back-claim'
import { useSoftKeyboard } from '../platform/keyboard/keyboard-occlusion'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { RoomShareForm } from './TaskTeam'
import { WorkspaceContext } from './WorkspaceContext'
import { Action, QueryFeedback, useWorkspaceStyles } from './WorkspaceControls'
import { WorkspaceConversation } from './WorkspaceConversation'
import { WorkspaceCreateSheet } from './WorkspaceCreateSheet'
import { WorkspacePersonalConnectors } from './WorkspacePersonalConnectors'
import { WorkspaceTask } from './WorkspaceTask'
import { useWorkspacePage } from './workspace-queries'
import { valueOf } from './workspace-service'

type Props = {
  bridge: ProjectAssistantBridge
  subject: string
  apiOrigin: string
  project: Project
  onOpenChange: (open: boolean) => void
  back: () => void
}

export function WorkspaceProject({
  bridge,
  subject,
  apiOrigin,
  project,
  back,
  onOpenChange
}: Props) {
  const styles = useWorkspaceStyles()
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const keyboardUp = useSoftKeyboard().visible
  const [tab, setTab] = useState<'chat' | 'context' | 'tasks' | 'repositories'>('chat')
  const [room, setRoom] = useState<Conversation | null>(null)
  const [plan, setPlan] = useState<Plan | null>(null)
  const [sheet, setSheet] = useState<'create' | 'share' | 'connectors' | null>(null)
  const projectId = project.id
  const rooms = useWorkspacePage(
    ['rooms', projectId],
    (cursor) => bridge.listConversations({ projectId, cursor }),
    15000,
    tab === 'chat' && !room
  )
  const plans = useWorkspacePage(
    ['plans', projectId],
    (cursor) => bridge.listPlans({ projectId, cursor }),
    5000,
    tab === 'tasks'
  )
  useLayoutEffect(() => {
    onOpenChange(true)
    return () => onOpenChange(false)
  }, [onOpenChange])
  const goBack = () => {
    if (room) {
      setRoom(null)
    } else if (plan) {
      setPlan(null)
    } else {
      back()
    }
    return true
  }
  useBackClaim(goBack)
  const conversations = rooms.data?.pages.flatMap((p) => p.items) ?? []
  const tasks = plans.data?.pages.flatMap((p) => p.items) ?? []
  const selectedPlan = plan && (tasks.find((p) => p.id === plan.id) ?? plan)
  const writable = project.status === 'active'
  const canShare =
    room && writable && project.owner === subject && !isWorkspaceAgentConversation(room)
  const create = t('projectAssistant.newRoom', 'New conversation')
  const share = t('task.share', 'Share this room with member')
  const roomTitle = (r: Conversation) =>
    isWorkspaceAgentConversation(r) ? t('projectAssistant.workspaceAgent', 'Cloud agent') : r.title
  return (
    <SafeAreaView style={room ? styles.screen : styles.page} edges={keyboardUp ? [] : ['bottom']}>
      <NavBar
        grouped={!room}
        leading={
          <NavBarButton
            icon={ChevronLeft}
            accessibilityLabel={t('common.back', 'Back')}
            onPress={goBack}
          />
        }
        title={room ? roomTitle(room) : (selectedPlan?.title ?? project.name)}
        subtitle={room || plan ? project.name : undefined}
        trailing={
          room && isWorkspaceAgentConversation(room) ? (
            <NavBarButton
              icon={Plug}
              accessibilityLabel={t('projectAssistant.connectorTitle', 'Connectors')}
              onPress={() => setSheet('connectors')}
            />
          ) : canShare ? (
            <NavBarButton
              icon={UserRoundPlus}
              accessibilityLabel={share}
              onPress={() => setSheet('share')}
            />
          ) : !room && !plan && writable && tab === 'chat' ? (
            <NavBarButton
              icon={SquarePen}
              accessibilityLabel={create}
              onPress={() => setSheet('create')}
            />
          ) : null
        }
        accessory={
          !room && !plan ? (
            <MobileSegmentedControl
              tabs
              scrollWhenCrowded
              style={styles.tabs}
              selected={tab}
              onSelect={setTab}
              segments={[
                { value: 'chat', label: t('projectAssistant.conversations', 'Chats') },
                {
                  value: 'repositories',
                  label: t('projectAssistant.repos', 'Repos'),
                  accessibilityLabel: t('projectAssistant.repositories', 'Repositories')
                },
                { value: 'context', label: t('projectAssistant.context', 'Context') },
                { value: 'tasks', label: t('projectAssistant.plans', 'Plans') }
              ]}
            />
          ) : null
        }
      />
      {room ? (
        <WorkspaceConversation
          key={room.id}
          bridge={bridge}
          room={room}
          subject={subject}
          apiOrigin={apiOrigin}
          writable={writable}
        />
      ) : selectedPlan ? (
        <WorkspaceTask
          key={selectedPlan.id + ':' + selectedPlan.currentVersion}
          bridge={bridge}
          project={project}
          plan={selectedPlan}
          subject={subject}
          apiOrigin={apiOrigin}
        />
      ) : (
        <ScrollView
          key={tab}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={[styles.stack, styles.grow]}
        >
          {tab === 'chat' ? (
            <>
              <QueryFeedback query={rooms} />
              {conversations.length > 0 && (
                <ListGroup separatorInset={LIST_LEADING_INSET}>
                  {conversations.map((r) => {
                    const Icon = isWorkspaceAgentConversation(r) ? Bot : MessageCircle
                    return (
                      <ListRow
                        key={r.id}
                        title={roomTitle(r)}
                        emphasis="content"
                        leading={<Icon size={20} color={colors.textSecondary} />}
                        navigates
                        onPress={() => setRoom(r)}
                      />
                    )
                  })}
                </ListGroup>
              )}
              {rooms.isSuccess && conversations.length === 0 && (
                <MobileStateView
                  icon={MessageCircle}
                  title={t('projectAssistant.noConversations', 'No conversations yet')}
                  action={writable ? { label: create, onPress: () => setSheet('create') } : null}
                />
              )}
              {rooms.hasNextPage && (
                <Action
                  label={t('projectAssistant.loadMore', 'Load more')}
                  disabled={rooms.isFetchingNextPage}
                  onPress={() => void rooms.fetchNextPage()}
                />
              )}
            </>
          ) : tab === 'repositories' ? (
            project.repositories?.length ? (
              project.repositories.map((url) => (
                <Text key={url} selectable style={styles.body}>
                  {url}
                </Text>
              ))
            ) : (
              <Text style={styles.meta}>
                {project.repositories
                  ? t('projectAssistant.noRepositories', 'No repositories linked to this project.')
                  : t(
                      'projectAssistant.repositoriesUnavailable',
                      'Update the workspace service to use shared repositories.'
                    )}
              </Text>
            )
          ) : tab === 'context' ? (
            <WorkspaceContext bridge={bridge} project={project} />
          ) : (
            <>
              <QueryFeedback query={plans} />
              {tasks.length > 0 && (
                <ListGroup separatorInset={LIST_LEADING_INSET}>
                  {tasks.map((p) => (
                    <ListRow
                      key={p.id}
                      title={p.title}
                      emphasis="content"
                      leading={<ClipboardList size={20} color={colors.textSecondary} />}
                      navigates
                      onPress={() => setPlan(p)}
                    />
                  ))}
                </ListGroup>
              )}
              {plans.hasNextPage && (
                <Action
                  label={t('projectAssistant.loadMore', 'Load more')}
                  disabled={plans.isFetchingNextPage}
                  onPress={() => void plans.fetchNextPage()}
                />
              )}
              {plans.isSuccess && !tasks.length && (
                <Text style={styles.meta}>
                  {t(
                    'home.workspacePlanHint',
                    'Generate a plan from a conversation to create a task.'
                  )}
                </Text>
              )}
            </>
          )}
        </ScrollView>
      )}
      {writable && (
        <WorkspaceCreateSheet
          visible={sheet === 'create'}
          title={create}
          placeholder={t('projectAssistant.roomName', 'Conversation name')}
          onClose={() => setSheet(null)}
          create={async (title, requestId) => {
            setRoom(await valueOf(bridge.createConversation({ projectId, title, requestId })))
          }}
        />
      )}
      {room && isWorkspaceAgentConversation(room) && (
        <BottomDrawer
          key={subject + room.id}
          visible={sheet === 'connectors'}
          onClose={() => setSheet(null)}
        >
          <WorkspacePersonalConnectors
            subject={subject}
            conversationId={room.id}
            request={bridge.personalConnector}
            officeRequest={bridge.officeConnector}
            onClose={() => setSheet(null)}
          />
        </BottomDrawer>
      )}
      {room && canShare && (
        <BottomDrawer visible={sheet === 'share'} onClose={() => setSheet(null)}>
          <SheetHeader title={share} onClose={() => setSheet(null)} />
          <View style={styles.group}>
            <RoomShareForm project={project} bridge={bridge} conversationId={room.id} />
          </View>
        </BottomDrawer>
      )}
    </SafeAreaView>
  )
}
