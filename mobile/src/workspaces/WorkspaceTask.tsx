import { useDeviceExecutionHosts, workspaceWorkerLabel } from './use-device-execution-hosts'
import { useState } from 'react'
import { Alert, ScrollView, Text, View } from 'react-native'
import { useQuery } from '@tanstack/react-query'
import type {
  OperationOutput,
  Plan,
  Project,
  ProjectAssistantBridge,
  WorkAction
} from '@orca-cloud/project-assistant-contract'
import {
  getPlanExecution,
  listExecutionHosts
} from '../../../src/shared/project-assistant-execution'
import { LegacyExecutionAgents } from '@orca-cloud/project-assistant-contract'
import { MobileSegmentedControl } from '../components/controls/MobileSegmentedControl'
import { TextField } from '../components/composer-input/TextField'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { Action, QueryFeedback, useWorkspaceStyles } from './WorkspaceControls'
import { useWorkspaceAction } from './workspace-queries'
import { valueOf } from './workspace-service'

const names = { codex: 'Codex', claude: 'Claude Code', kimi: 'Kimi Code', pi: 'Pi' }
type Agent = keyof typeof names
export function WorkspaceTask({
  bridge,
  project,
  plan,
  subject,
  apiOrigin,
  pairedHostId
}: {
  bridge: ProjectAssistantBridge
  project: Project
  plan: Plan
  subject: string
  apiOrigin?: string
  pairedHostId: string
}) {
  const styles = useWorkspaceStyles()
  const t = useMobileTranslation()
  const { id: planId, currentVersion: version } = plan
  const projectId = project.id
  const doc = useQuery({
    queryKey: ['plan', planId, version],
    queryFn: () => valueOf(bridge.getPlanVersion({ planId, version }))
  })
  const work = useQuery({
    queryKey: ['work', planId],
    queryFn: () => valueOf(bridge.getPlanWork({ planId })),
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
  const roles = useQuery({
    queryKey: ['roles', planId, version],
    queryFn: () => valueOf(bridge.getContributionReview({ projectId, planId, version })),
    refetchInterval: 15000
  })
  const write = project.status === 'active'
  const owner = subject === project.owner
  const executor = write && (owner || (!roles.error && subject === roles.data?.executor))
  const reviewer = write && (owner || (!roles.error && subject === roles.data?.reviewer))
  const state = work.error ? undefined : work.data
  const runPending = execution.data?.runs.some((r) =>
    ['queued', 'claimed', 'running'].includes(r.phase)
  )
  const canDispatch = Boolean(
    executor && state && state.version === version && state.stage === 'in-progress' && !runPending
  )
  const hosts = useDeviceExecutionHosts(bridge, projectId, pairedHostId, canDispatch, {
    expectedSubject: subject,
    apiOrigin
  })
  const [reason, setReason] = useState('')
  const [criteria, setCriteria] = useState('')
  const [hostId, setHost] = useState('')
  const [agent, setAgent] = useState<Agent>()
  const action = useWorkspaceAction()
  const host = hosts.data?.length === 1 ? hosts.data[0] : hosts.data?.find((h) => h.id === hostId)
  const available: readonly Agent[] =
    host?.capabilities?.agents ?? (host ? LegacyExecutionAgents : [])
  const selected = agent && available.includes(agent) ? agent : available[0]
  const change = (step: WorkAction) => {
    if (!state) {
      return
    }
    const input = { planId, version, expectedRevision: state.revision, action: step }
    void action.run(input, (requestId) => valueOf(bridge.updatePlanWork({ ...input, requestId })))
  }
  const config = execution.data?.configuration
  const dispatch = () => {
    if (
      !host ||
      !selected ||
      !state ||
      !executor ||
      !execution.data ||
      (config && config.revision !== state.revision)
    ) {
      return
    }
    const input = {
      planId,
      hostId: host.id,
      agent: selected,
      expectedRevision: state.revision,
      ...(config && { checkout: config.effective, start: 'fresh' as const })
    }
    const folder =
      input.checkout?.repositoryUrl ?? t('home.workspacePairedFolder', 'Paired working folder')
    Alert.alert(
      t('home.workspaceDispatch', 'Dispatch task'),
      [
        plan.title + ' · v' + version,
        workspaceWorkerLabel(host, hosts.data ?? []) + ' · ' + names[selected],
        folder,
        input.checkout?.branch
      ]
        .filter(Boolean)
        .join('\n'),
      [
        { text: t('common.cancel', 'Cancel'), style: 'cancel' },
        {
          text: t('home.workspaceDispatch', 'Dispatch task'),
          onPress: () =>
            void action.run(input, (requestId) =>
              valueOf(bridge.dispatchPlanExecution({ ...input, requestId }))
            )
        }
      ]
    )
  }
  const lines = criteria
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.stack}>
      <QueryFeedback query={doc} />
      {!doc.error && doc.data && (
        <Text selectable style={styles.body}>
          {doc.data.markdown}
        </Text>
      )}
      <QueryFeedback query={work} />
      {state && (
        <>
          <Text style={styles.title}>
            {t('home.workspaceTask', 'Task')} ·{' '}
            {t('home.workspaceStage.' + state.stage, state.stage)}
          </Text>
          {reviewer &&
            (version > state.version || (!state.taskId && state.stage !== 'approved')) &&
            state.stage !== 'accepted' && (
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
                  label={t('home.workspaceApprove', 'Approve plan')}
                  disabled={
                    action.busy ||
                    !reason.trim() ||
                    !lines.length ||
                    lines.length > 20 ||
                    new Set(lines).size !== lines.length ||
                    lines.some((line) => line.length > 500)
                  }
                  onPress={() => change({ kind: 'approve', reason, criteria: lines })}
                />
              </>
            )}
          {executor && state.version === version && state.stage === 'approved' && (
            <Action
              primary
              label={t('home.workspaceCreateTask', 'Create task')}
              disabled={action.busy}
              onPress={() => change({ kind: 'create-task' })}
            />
          )}
          {executor && state.version === version && ['ready', 'rework'].includes(state.stage) && (
            <Action
              primary
              label={t('home.workspaceStart', 'Start work')}
              disabled={action.busy}
              onPress={() => change({ kind: 'start' })}
            />
          )}
          {executor &&
            state.version === version &&
            state.stage === 'in-progress' &&
            !runPending && (
              <>
                <Text style={styles.title}>
                  {t('home.workspaceComputer', 'Execution computer')}
                </Text>
                {hosts.offlineProblem ? (
                  <Text accessibilityRole="alert" style={styles.error}>
                    {hosts.offlineProblem}
                  </Text>
                ) : (
                  <QueryFeedback query={hosts} />
                )}
                {!hosts.error &&
                  hosts.data?.map((h) => (
                    <Action
                      key={h.id}
                      primary={h.id === host?.id}
                      label={workspaceWorkerLabel(h, hosts.data ?? [])}
                      onPress={() => {
                        setHost(h.id)
                        setAgent(undefined)
                      }}
                    />
                  ))}
                {hosts.data?.length === 0 && (
                  <Text style={styles.meta}>
                    {t(
                      'home.workspaceNoHosts',
                      'Pair a computer in this workspace’s execution host settings and start orca project worker on that computer.'
                    )}
                  </Text>
                )}
                {available.length > 0 && (
                  <MobileSegmentedControl
                    selected={selected}
                    onSelect={setAgent}
                    segments={available.map((value) => ({ value, label: names[value] }))}
                  />
                )}
                {host && !available.length && (
                  <Text style={styles.meta}>
                    {t('home.workspaceNoAgent', 'This computer reports no available agents.')}
                  </Text>
                )}
                {config?.previous && (
                  <Text style={styles.meta}>
                    {t(
                      'home.workspaceFresh',
                      'This dispatch starts a new checkout from the base branch.'
                    )}
                  </Text>
                )}
                <Action
                  primary
                  label={t('home.workspaceDispatch', 'Dispatch task')}
                  disabled={
                    action.busy ||
                    !selected ||
                    !host ||
                    !!hosts.error ||
                    !!execution.error ||
                    !execution.data ||
                    !!(config && config.revision !== state.revision)
                  }
                  onPress={dispatch}
                />
              </>
            )}
        </>
      )}
      <QueryFeedback query={execution} />
      {!execution.error &&
        execution.data?.runs.map((r) => (
          <ExecutionResult
            key={r.runId}
            run={r}
            host={historyHosts.data?.hosts.find((h) => h.id === r.hostId)?.label ?? r.hostId}
          />
        ))}
      {action.error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {action.error.message}
        </Text>
      )}
    </ScrollView>
  )
}
function ExecutionResult({
  run,
  host
}: {
  run: OperationOutput<'getPlanExecution'>['runs'][number]
  host: string
}) {
  const styles = useWorkspaceStyles()
  const t = useMobileTranslation()
  return (
    <View style={styles.group}>
      <Text style={styles.title}>
        {names[run.agent]} · {host}
      </Text>
      <Text style={styles.meta}>
        {t('home.workspaceStage.' + run.phase, run.phase)} · #{run.attempt} ·{' '}
        {t('home.workspaceStage.' + run.verdict, run.verdict)}
      </Text>
      {run.revocation && (
        <Text style={run.revocation.stopConfirmed ? styles.meta : styles.error}>
          {run.revocation.stopConfirmed
            ? t('home.workspaceRunStoppedAfterRevocation', 'Stopped after revocation')
            : t('home.workspaceRunRevokedAwaitingStop', 'Revoked — waiting for local stop')}
        </Text>
      )}
      {run.artifact && (
        <Text selectable style={styles.body}>
          {run.artifact}
        </Text>
      )}
      {run.evidence && (
        <Text selectable style={styles.body}>
          {run.evidence}
        </Text>
      )}
    </View>
  )
}
