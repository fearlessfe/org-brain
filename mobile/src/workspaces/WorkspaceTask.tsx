import { useState, type ReactNode } from 'react'
import { ActivityIndicator, ScrollView, Text, View } from 'react-native'
import { useQuery, useInfiniteQuery } from '@tanstack/react-query'
import type { PlanWorkItem, WorkAction } from '@orca-cloud/project-assistant-contract'
import {
  getPlanExecution,
  getPlanWorkWithDelivery,
  listExecutionHosts
} from '../../../src/shared/project-assistant-execution'
import { TextField } from '../components/composer-input/TextField'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { Action, QueryFeedback, useWorkspaceStyles } from './WorkspaceControls'
import { useWorkspaceAction } from './workspace-queries'
import { valueOf } from './workspace-service'
import { useWorkspaceComputer, WorkspaceComputerPicker } from './WorkspaceComputer'
import { TaskDispatch } from './TaskDispatch'
import {
  ExecutionResult,
  Inspection,
  WorkEvent,
  type ChangeWork,
  type useInspectionDraft
} from './TaskActivity'
import { matchesWorkItem, TaskGroup, type TaskProps } from './TaskControls'
import { TaskFiles } from './TaskFiles'
import { useHubCapabilities } from './WorkspaceHub'
import { TaskTeam, TaskReviewRequest } from './TaskTeam'
import { TaskReviews } from './TaskReviews'

export type WorkReceipt =
  | { kind: 'updated'; stage: string }
  | { kind: 'accepted' | 'started' }
  | { kind: 'returned'; executor?: string }

type WorkTarget = {
  item: PlanWorkItem
  timing: ReactNode
  draft: ReturnType<typeof useInspectionDraft>
  complete: (receipt: WorkReceipt) => void
}

export function WorkspaceTask(props: TaskProps & { target?: WorkTarget }) {
  const { bridge, project, plan, subject } = props
  const { computer } = useWorkspaceComputer()
  const styles = useWorkspaceStyles()
  const t = useMobileTranslation()
  const workItem = props.target?.item
  const capabilities = useHubCapabilities(bridge)
  const planId = plan.id
  const version = workItem?.target.version ?? plan.currentVersion
  const projectId = project.id
  const doc = useQuery({
    queryKey: ['plan', planId, version],
    queryFn: () => valueOf(bridge.getPlanVersion({ planId, version }))
  })
  const work = useInfiniteQuery({
    queryKey: ['work', planId],
    initialPageParam: undefined,
    queryFn: ({ pageParam }: { pageParam?: number }) =>
      valueOf(getPlanWorkWithDelivery(bridge, { planId, before: pageParam })),
    getNextPageParam: (p) => p.nextBefore ?? undefined,
    refetchInterval: 5000
  })
  const execution = useQuery({
    queryKey: ['execution', planId],
    queryFn: () => valueOf(getPlanExecution(bridge, planId)),
    refetchInterval: 5000
  })
  const historyHosts = useQuery({
    queryKey: ['hosts', projectId],
    queryFn: () => valueOf(listExecutionHosts(bridge, projectId)),
    enabled: Boolean(execution.data?.runs.length)
  })
  const roles = useInfiniteQuery({
    queryKey: ['roles', planId, version],
    initialPageParam: undefined,
    queryFn: ({ pageParam }: { pageParam?: number }) =>
      valueOf(
        bridge.getContributionReview({
          projectId,
          planId,
          version,
          before: pageParam,
          includeDrafts: true
        })
      ),
    getNextPageParam: (p) => p.nextBefore ?? undefined,
    refetchInterval: 15000
  })
  const action = useWorkspaceAction()
  const state = work.error ? undefined : work.data?.pages[0]
  const team = roles.error ? undefined : roles.data?.pages[0]
  const write = project.status === 'active'
  const owner = subject === project.owner
  const executor = write && (owner || subject === team?.executor)
  const reviewer = write && (owner || subject === team?.reviewer)
  const current = state?.version === version
  const canRequest = !!(
    executor &&
    team &&
    state &&
    capabilities.data?.workActivity &&
    version === plan.currentVersion &&
    state.stage !== 'accepted' &&
    (version > state.version ||
      ['discussion', 'deferred', 'changes-requested'].includes(state.stage))
  )
  const task = state && { ...props, version, work: state, action }
  const runs = execution.error ? [] : (execution.data?.runs ?? [])
  const latest = state?.events.find((e) => e.action.kind === 'start')?.revision
  const running = runs.some((r) => ['queued', 'claimed', 'running'].includes(r.phase))
  const canStart = executor && current && ['ready', 'rework'].includes(state.stage)
  const canDeliver =
    current &&
    executor &&
    state?.stage === 'in-progress' &&
    !running &&
    !execution.error &&
    !!execution.data
  const change = (step: WorkAction) => {
    if (!state) {
      return Promise.resolve(false)
    }
    const input = { planId, version, expectedRevision: state.revision, action: step }
    return action.run(input, async (requestId) => {
      await valueOf(bridge.updatePlanWork({ ...input, requestId }))
      if (step.kind === 'inspect') {
        props.target?.complete(
          step.checks.every((check) => check.passed)
            ? { kind: 'accepted' }
            : { kind: 'returned', executor: team?.memberLabels?.[team.executor] }
        )
      } else if (step.kind === 'start') {
        props.target?.complete({ kind: 'started' })
      } else if (step.kind !== 'self-review') {
        const stage = {
          'create-task': 'ready',
          approve: state.taskId ? 'ready' : 'approved',
          defer: 'deferred',
          'request-changes': 'changes-requested',
          submit: 'submitted'
        }[step.kind]
        props.target?.complete({ kind: 'updated', stage })
      }
    })
  }
  const events = work.error ? [] : (work.data?.pages.flatMap((p) => p.events) ?? [])
  if (
    workItem &&
    (!state ||
      !team ||
      !doc.data ||
      doc.error ||
      !work.isFetchedAfterMount ||
      !roles.isFetchedAfterMount ||
      !doc.isFetchedAfterMount)
  ) {
    return (
      <View style={styles.stack}>
        {doc.error || work.error || roles.error ? (
          <QueryFeedback
            draftRetained={!!props.target?.draft[0]}
            query={doc.error ? doc : work.error ? work : roles}
          />
        ) : (
          <ActivityIndicator />
        )}
      </View>
    )
  }
  if (
    workItem &&
    (!state ||
      !team ||
      !matchesWorkItem(workItem, state, team) ||
      (workItem.kind === 'review-plan' || workItem.kind === 'inspect-submission'
        ? subject !== team.reviewer
        : subject !== team.executor))
  ) {
    return (
      <View style={styles.stack}>
        <Text style={styles.meta}>
          {t(
            'projectAssistant.workUnavailable',
            'This item has been handled or is no longer available.'
          )}
        </Text>
      </View>
    )
  }
  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.stack}>
      {props.target?.timing}
      <QueryFeedback query={doc} />
      {!!doc.data && !doc.error && (
        <TaskGroup label={t('task.plan', 'Plan') + ' v' + version}>
          <Text selectable style={styles.body}>
            {doc.data.markdown}
          </Text>
        </TaskGroup>
      )}
      <QueryFeedback query={work} />
      <QueryFeedback query={roles} />
      {task && state && (
        <>
          <Text style={styles.title}>
            {t('home.workspaceTask', 'Task')} ·{' '}
            {t('home.workspaceStage.' + state.stage, state.stage)}
          </Text>
          {team && (
            <TaskTeam key={[team.executor, team.reviewer].join(':')} task={task} data={team} />
          )}
          {!!state.criteria.length && (
            <TaskGroup
              label={t('task.criteria', 'Acceptance criteria') + ' · ' + state.criteria.length}
            >
              {state.criteria.map((criterion, i) => (
                <Text key={criterion} style={styles.body}>
                  {i + 1}. {criterion}
                </Text>
              ))}
            </TaskGroup>
          )}
          {canRequest && team && <TaskReviewRequest task={task} data={team} />}
          {reviewer &&
            version === plan.currentVersion &&
            (version > state.version ||
              (!state.taskId && state.stage !== 'approved') ||
              ['deferred', 'changes-requested'].includes(state.stage)) &&
            state.stage !== 'accepted' && (
              <Approval key={`approval-${version}`} disabled={action.busy} change={change} />
            )}
          {workItem?.kind === 'check-version' && (
            <Text style={styles.body}>
              {t('projectAssistant.workCheckVersion', 'Check the new plan version')} ·{' '}
              {t('task.version', 'v{{version}}', { version: plan.currentVersion })}
            </Text>
          )}
          {executor && current && version === plan.currentVersion && state.stage === 'approved' && (
            <Action
              primary
              label={t('home.workspaceCreateTask', 'Create task')}
              disabled={action.busy}
              onPress={() => void change({ kind: 'create-task' })}
            />
          )}
          {state.stage === 'rework' && state.events[0]?.action.kind === 'inspect' && (
            <WorkEvent event={state.events[0]} task={task} />
          )}
          {(canStart || canDeliver) && <WorkspaceComputerPicker disabled={action.busy} />}
          {canStart && computer && (
            <Action
              primary
              label={t('home.workspaceStart', 'Start work')}
              disabled={action.busy}
              onPress={() => void change({ kind: 'start' })}
            />
          )}
          {canDeliver && computer && execution.data && doc.data && !doc.error && (
            <TaskDispatch task={task} execution={execution.data} markdown={doc.data.markdown} />
          )}
          {current && reviewer && state.stage === 'submitted' && (
            <Inspection
              key={`inspect-${state.submission}`}
              draft={props.target?.draft}
              task={task}
              change={change}
            />
          )}
          {action.error && (
            <Text accessibilityRole="alert" style={styles.error}>
              {action.error.message}
            </Text>
          )}
          <QueryFeedback query={execution} />
          {runs.map((run, i) => {
            const result = (
              <ExecutionResult
                run={run}
                criteria={run.attempt === latest ? state.criteria : undefined}
                host={
                  historyHosts.data?.hosts.find((h) => h.id === run.hostId)?.label ?? run.hostId
                }
              />
            )
            return i === 0 && run.attempt === latest ? (
              <View key={run.runId}>{result}</View>
            ) : (
              <TaskGroup
                key={run.runId}
                label={
                  t('task.run', 'Execution') +
                  ' #' +
                  run.attempt +
                  ' · ' +
                  t('home.workspaceStage.' + run.phase, run.phase)
                }
              >
                {result}
              </TaskGroup>
            )
          })}
          {state.taskId && (
            <TaskFiles
              key={`files-${state.revision}`}
              task={task}
              canSubmit={canDeliver}
              change={change}
              canUpload={executor && current && !running && state.stage !== 'accepted'}
              run={runs[0]}
            />
          )}
          {team && (
            <TaskGroup label={t('task.reviews', 'Contribution review')}>
              <TaskReviews
                key={version}
                task={task}
                data={{ ...team, reviews: roles.data?.pages.flatMap((p) => p.reviews) ?? [] }}
                events={events}
              />
              {roles.hasNextPage && (
                <Action
                  label={t('task.more', 'Load more')}
                  disabled={roles.isFetchingNextPage}
                  onPress={() => void roles.fetchNextPage()}
                />
              )}
            </TaskGroup>
          )}
          {events.length > 0 && (
            <TaskGroup label={t('task.activity', 'Activity')}>
              {events.map((event) => (
                <WorkEvent key={event.revision} task={task} event={event} />
              ))}
              {work.hasNextPage && (
                <Action
                  label={t('task.more', 'Load more')}
                  disabled={work.isFetchingNextPage}
                  onPress={() => void work.fetchNextPage()}
                />
              )}
            </TaskGroup>
          )}
        </>
      )}
    </ScrollView>
  )
}

function Approval({ disabled, change }: { disabled: boolean; change: ChangeWork }) {
  const t = useMobileTranslation()
  const [reason, setReason] = useState('')
  const [criteria, setCriteria] = useState('')
  const lines = criteria
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
  return (
    <>
      <TextField
        label={t('home.workspaceReason', 'Approval reason')}
        value={reason}
        onChangeText={setReason}
        maxLength={4000}
      />
      <TextField
        multiline
        label={t('home.workspaceCriteria', 'Acceptance criteria (one per line)')}
        value={criteria}
        onChangeText={setCriteria}
      />
      <Action
        primary
        label={t('home.workspaceApprove', 'Approve plan')}
        disabled={
          disabled ||
          !reason.trim() ||
          lines.length < 1 ||
          lines.length > 20 ||
          new Set(lines).size !== lines.length ||
          lines.some((s) => s.length > 500)
        }
        onPress={() => void change({ kind: 'approve', criteria: lines, reason })}
      />
      {(['defer', 'request-changes'] as const).map((kind) => (
        <Action
          key={kind}
          label={t('task.' + kind, kind)}
          disabled={disabled || !reason.trim()}
          onPress={() => void change({ kind, reason })}
        />
      ))}
    </>
  )
}
