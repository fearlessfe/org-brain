import { RoomShare } from './TaskTeam'
import { listWorkspaceProjects } from '../../../src/shared/project-assistant-repositories'
import { JieshengIntroduction } from './JieshengIntroduction'
import { useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { useQuery } from '@tanstack/react-query'
import type {
  Conversation,
  Plan,
  Project,
  ProjectAssistantBridge
} from '@orca-cloud/project-assistant-contract'
import { isWorkspaceAgentConversation } from '@orca-cloud/project-assistant-contract'
import { MobileSegmentedControl } from '../components/controls/MobileSegmentedControl'
import { TextField } from '../components/composer-input/TextField'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useBackClaim } from '../navigation/use-back-claim'
import { Action, QueryFeedback, useWorkspaceStyles } from './WorkspaceControls'
import { useWorkspaceAction, useWorkspacePage } from './workspace-queries'
import { valueOf } from './workspace-service'
import { WorkspaceConversation } from './WorkspaceConversation'
import { WorkspaceTask } from './WorkspaceTask'

type Props = {
  bridge: ProjectAssistantBridge
  subject: string
  pairedHostId: string
  apiOrigin: string
}
export function WorkspaceCatalog({ bridge, subject, pairedHostId, apiOrigin }: Props) {
  const styles = useWorkspaceStyles()
  const t = useMobileTranslation()
  const [id, select] = useState<string | null>(null)
  const [name, setName] = useState('')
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
      <Workspace
        key={selected.id}
        pairedHostId={pairedHostId}
        project={selected}
        bridge={bridge}
        subject={subject}
        apiOrigin={apiOrigin}
        back={() => select(null)}
      />
    )
  }
  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.stack}>
      <JieshengIntroduction />
      <QueryFeedback query={page} />
      {projects.map((p) => (
        <Action key={p.id} label={p.name} onPress={() => select(p.id)} />
      ))}
      {page.hasNextPage && (
        <Action
          label={t('projectAssistant.loadMore', 'Load more')}
          onPress={() => void page.fetchNextPage()}
        />
      )}
      <TextField
        label={t('projectAssistant.workspaceName', 'Workspace name')}
        value={name}
        maxLength={200}
        onChangeText={setName}
      />
      <Action
        label={t('projectAssistant.newWorkspace', 'New workspace')}
        disabled={action.busy || !name.trim()}
        onPress={() =>
          void action.run(['create', name], async (requestId) => {
            const p = await valueOf(bridge.createProject({ name: name.trim(), requestId }))
            setName('')
            select(p.id)
          })
        }
      />
      <Action
        label={t('projectAssistant.signOut', 'Sign out')}
        onPress={() => void action.run('sign-out', () => valueOf(bridge.signOut({})))}
      />
      {action.error && <Text style={styles.error}>{action.error.message}</Text>}
    </ScrollView>
  )
}

function Workspace({
  pairedHostId,
  bridge,
  subject,
  apiOrigin,
  project,
  back
}: Props & { project: Project; back: () => void }) {
  const styles = useWorkspaceStyles()
  const t = useMobileTranslation()
  const [tab, setTab] = useState<'chat' | 'context' | 'tasks' | 'repositories'>('chat')
  const [room, setRoom] = useState<Conversation | null>(null)
  const [plan, setPlan] = useState<Plan | null>(null)
  const [name, setName] = useState('')
  const projectId = project.id
  const rooms = useWorkspacePage(
    ['rooms', projectId],
    (cursor) => bridge.listConversations({ projectId, cursor }),
    15000
  )
  const plans = useWorkspacePage(
    ['plans', projectId],
    (cursor) => bridge.listPlans({ projectId, cursor }),
    5000,
    tab === 'tasks'
  )
  const action = useWorkspaceAction()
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
  const selectedPlan =
    plan && (plans.data?.pages.flatMap((p) => p.items).find((p) => p.id === plan.id) ?? plan)
  const writable = project.status === 'active'
  return (
    <View style={styles.screen}>
      <View style={styles.composer}>
        <Action
          label={'‹ ' + (room || plan ? project.name : t('home.cloudWorkspaces', 'Jiesheng'))}
          onPress={goBack}
        />
        <Text style={styles.title}>
          {room
            ? isWorkspaceAgentConversation(room)
              ? t('projectAssistant.workspaceAgent', 'Cloud agent')
              : room.title
            : (plan?.title ?? project.name)}
        </Text>
        {room && writable && project.owner === subject && !isWorkspaceAgentConversation(room) && (
          <RoomShare key={room.id} project={project} bridge={bridge} conversationId={room.id} />
        )}
      </View>
      {room ? (
        <WorkspaceConversation
          key={room.id}
          pairedHostId={pairedHostId}
          bridge={bridge}
          room={room}
          subject={subject}
          apiOrigin={apiOrigin}
          writable={writable}
        />
      ) : selectedPlan ? (
        <WorkspaceTask
          pairedHostId={pairedHostId}
          key={selectedPlan.id + ':' + selectedPlan.currentVersion}
          bridge={bridge}
          project={project}
          plan={selectedPlan}
          subject={subject}
          apiOrigin={apiOrigin}
        />
      ) : (
        <>
          <MobileSegmentedControl
            tabs
            fill
            selected={tab}
            onSelect={setTab}
            segments={[
              { value: 'chat', label: t('projectAssistant.conversations', 'Conversations') },
              { value: 'repositories', label: t('projectAssistant.repositories', 'Repositories') },
              { value: 'context', label: t('projectAssistant.context', 'Context') },
              { value: 'tasks', label: t('projectAssistant.plans', 'Plans') }
            ]}
          />
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.stack}>
            {tab === 'chat' ? (
              <>
                <QueryFeedback query={rooms} />
                {!rooms.error &&
                  rooms.data?.pages
                    .flatMap((p) => p.items)
                    .map((r) => (
                      <Action
                        label={
                          isWorkspaceAgentConversation(r)
                            ? t('projectAssistant.workspaceAgent', 'Cloud agent')
                            : r.title
                        }
                        key={r.id}
                        onPress={() => setRoom(r)}
                      />
                    ))}
                {rooms.hasNextPage && (
                  <Action
                    label={t('projectAssistant.loadMore', 'Load more')}
                    onPress={() => void rooms.fetchNextPage()}
                  />
                )}
                {writable && (
                  <>
                    <TextField
                      value={name}
                      onChangeText={setName}
                      maxLength={200}
                      label={t('projectAssistant.roomName', 'Room name')}
                    />
                    <Action
                      label={t('projectAssistant.newRoom', 'New room')}
                      disabled={action.busy || !name.trim()}
                      onPress={() =>
                        void action.run(['room', name], async (requestId) => {
                          const r = await valueOf(
                            bridge.createConversation({ projectId, title: name.trim(), requestId })
                          )
                          setName('')
                          setRoom(r)
                        })
                      }
                    />
                  </>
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
                    ? t(
                        'projectAssistant.noRepositories',
                        'No repositories linked to this workspace.'
                      )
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
                {!plans.error &&
                  plans.data?.pages
                    .flatMap((p) => p.items)
                    .map((p) => <Action key={p.id} label={p.title} onPress={() => setPlan(p)} />)}
                {plans.hasNextPage && (
                  <Action
                    label={t('projectAssistant.loadMore', 'Load more')}
                    onPress={() => void plans.fetchNextPage()}
                  />
                )}
                {plans.data?.pages[0]?.items.length === 0 && (
                  <Text style={styles.meta}>
                    {t(
                      'home.workspacePlanHint',
                      'Generate a plan from a conversation to create a task.'
                    )}
                  </Text>
                )}
              </>
            )}
            {action.error && <Text style={styles.error}>{action.error.message}</Text>}
          </ScrollView>
        </>
      )}
    </View>
  )
}

function WorkspaceContext({
  bridge,
  project
}: {
  bridge: ProjectAssistantBridge
  project: Project
}) {
  const styles = useWorkspaceStyles()
  const t = useMobileTranslation()
  const projectId = project.id
  const query = useQuery({
    queryKey: ['context', projectId],
    queryFn: () => valueOf(bridge.getContext({ projectId })),
    refetchInterval: 15000
  })
  const [text, setText] = useState('')
  const action = useWorkspaceAction()
  return (
    <>
      <QueryFeedback query={query} />
      {!query.error && query.data && (
        <>
          <Text style={styles.meta}>v{query.data.version}</Text>
          {query.data.entries.map((entry) => (
            <Text key={entry.id} selectable style={styles.body}>
              {entry.text}
            </Text>
          ))}
          {project.status === 'active' && (
            <>
              <TextField
                multiline
                value={text}
                onChangeText={setText}
                label={t('projectAssistant.background', 'Background')}
              />
              <Action
                label={t('projectAssistant.save', 'Save')}
                disabled={action.busy || !text.trim()}
                onPress={async () => {
                  if (!query.data) {
                    return
                  }
                  const change = {
                    projectId,
                    expectedVersion: query.data.version,
                    patch: [
                      {
                        kind: 'add',
                        category: 'background',
                        text: text.trim(),
                        source: { kind: 'manual' }
                      }
                    ]
                  } as const
                  if (
                    await action.run(change, (requestId) =>
                      valueOf(
                        bridge.patchContext({ ...change, patch: [...change.patch], requestId })
                      )
                    )
                  ) {
                    setText('')
                  }
                }}
              />
            </>
          )}
        </>
      )}
      {action.error && <Text style={styles.error}>{action.error.message}</Text>}
    </>
  )
}
