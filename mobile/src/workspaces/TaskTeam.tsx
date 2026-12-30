import { useWorkspaceAction } from './workspace-queries'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Text, View } from 'react-native'
import {
  MemberEmailSchema,
  type ContributionAction,
  type ConversationId
} from '@orca-cloud/project-assistant-contract'
import { TextField } from '../components/composer-input/TextField'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { Action, QueryFeedback, useWorkspaceStyles } from './WorkspaceControls'
import { Choices, TaskGroup, type TaskContext, type ReviewData } from './TaskControls'
import { valueOf } from './workspace-service'
type Props = { task: TaskContext; data: ReviewData }

export function updateTeam(
  { action, bridge, project, plan }: TaskContext,
  change: ContributionAction
) {
  const input = { projectId: project.id, planId: plan.id, action: change }
  return action.run(input, (requestId) =>
    valueOf(bridge.updateContributionReview({ ...input, requestId }))
  )
}
export function memberName(data: ReviewData, id: string) {
  return data.memberLabels?.[id] ?? id
}

export function TaskTeam({ task, data }: Props) {
  const { action, project, subject, bridge } = task
  const styles = useWorkspaceStyles()
  const t = useMobileTranslation()
  const [executor, setExecutor] = useState(data.executor)
  const [reviewer, setReviewer] = useState(data.reviewer)
  const name = (id: string) => memberName(data, id)
  return (
    <TaskGroup label={t('task.team', 'Team and roles')}>
      <Text style={styles.body}>
        {t('task.executor', 'Executor')} · {name(data.executor)}
        {'\n'}
        {t('task.reviewer', 'Reviewer')} · {name(data.reviewer)}
      </Text>
      {subject === data.owner && project.status === 'active' && (
        <>
          <Choices
            label={t('task.executor', 'Executor')}
            name={name}
            options={data.members}
            value={executor}
            select={setExecutor}
          />
          <Choices
            label={t('task.reviewer', 'Reviewer')}
            name={name}
            options={data.members}
            value={reviewer}
            select={setReviewer}
          />
          <Action
            label={t('task.assign', 'Save roles')}
            disabled={
              action.busy ||
              !data.members.includes(executor) ||
              !data.members.includes(reviewer) ||
              (executor === data.executor && reviewer === data.reviewer)
            }
            onPress={() => void updateTeam(task, { kind: 'assign', executor, reviewer })}
          />
          <RoomShare project={project} bridge={bridge} conversationId={data.roomId} />
        </>
      )}
    </TaskGroup>
  )
}

function RoomShare(props: RoomShareProps) {
  const t = useMobileTranslation()
  return (
    <TaskGroup label={t('task.share', 'Share this room with member')}>
      <RoomShareForm {...props} />
    </TaskGroup>
  )
}

type RoomShareProps = Pick<TaskContext, 'bridge' | 'project'> & { conversationId: ConversationId }

export function RoomShareForm({ bridge, project, conversationId }: RoomShareProps) {
  const [email, setEmail] = useState('')
  const [shared, setShared] = useState(false)
  const t = useMobileTranslation()
  const styles = useWorkspaceStyles()
  const action = useWorkspaceAction()
  const target = MemberEmailSchema.safeParse(email)
  return (
    <>
      <TextField
        autoCapitalize="none"
        keyboardType="email-address"
        label={t('task.member', 'Member email')}
        value={email}
        onChangeText={(v) => {
          setShared(false)
          setEmail(v)
        }}
      />
      <Action
        label={t('task.share', 'Share this room with member')}
        disabled={!target.success || action.busy}
        onPress={async () => {
          if (!target.success) {
            return
          }
          const input = {
            projectId: project.id,
            conversationId,
            email: target.data
          }
          if (
            await action.run(input, (requestId) =>
              valueOf(bridge.shareProjectRoom({ ...input, requestId }))
            )
          ) {
            setShared(true)
            setEmail('')
          }
        }}
      />

      {shared && <Text style={styles.meta}>{t('task.shared', 'Conversation shared.')}</Text>}
      {action.error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {action.error.message}
        </Text>
      )}
    </>
  )
}

export function TaskReviewRequest({ task, data }: Props) {
  const t = useMobileTranslation()
  const styles = useWorkspaceStyles()
  const { plan, action, bridge, version, work } = task
  const planId = plan.id
  const review = useQuery({
    queryKey: ['plan-review-request', planId, version, work.revision],
    queryFn: () =>
      valueOf(bridge.planReviewRequest({ planId, version, action: { kind: 'status' } })),
    refetchInterval: 15000,
    gcTime: 0
  })
  if (!review.isSuccess) {
    return <QueryFeedback query={review} />
  }
  const { invitationId } = review.data
  const change = invitationId
    ? { kind: 'withdraw' as const, invitationId }
    : { kind: 'request' as const, reviewer: data.reviewer, expectedRevision: work.revision }
  return (
    <View style={styles.group}>
      <Text style={styles.meta}>
        {t('projectAssistant.workReviewer', 'Reviewer · {{name}}', {
          name: memberName(data, data.reviewer)
        })}
      </Text>
      <Action
        label={
          invitationId
            ? t('projectAssistant.workWithdraw', 'Withdraw review request')
            : t('projectAssistant.workInvite', 'Request review')
        }
        disabled={action.busy}
        onPress={() =>
          void action.run({ planId, version, change }, (requestId) =>
            valueOf(bridge.planReviewRequest({ planId, version, action: { ...change, requestId } }))
          )
        }
      />
    </View>
  )
}
