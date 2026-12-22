import { useState } from 'react'
import { Alert, Text, View } from 'react-native'
import {
  ExecutionCheckoutSchema,
  type ExecutionCheckout,
  LegacyExecutionAgents,
  ParallelPlanSchema,
  type OperationInput,
  type ParallelPlan
} from '@orca-cloud/project-assistant-contract'
import {
  splitSections,
  supportsParallelDelivery
} from '../../../src/shared/project-assistant-parallel'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { Action, QueryFeedback, useWorkspaceStyles } from './WorkspaceControls'
import { TextField } from '../components/composer-input/TextField'
import { Choices, TaskGroup, type TaskContext, type Execution, type Run } from './TaskControls'
import { useDeviceExecutionHosts } from './use-device-execution-hosts'
import type { DeviceExecutionHost } from './device-execution-host-resolver'
import { valueOf } from './workspace-service'

export const agentNames = { codex: 'Codex', claude: 'Claude Code', pi: 'Pi', kimi: 'Kimi Code' }
type Dispatch = Omit<OperationInput<'dispatchPlanExecution'>, 'requestId'>
type Props = { task: TaskContext; execution: Execution; markdown: string }
const pair = ['codex', 'claude'] as const

export function TaskDispatch(props: Props) {
  const { bridge, project, pairedHostId, subject, apiOrigin, work } = props.task
  const t = useMobileTranslation()
  const styles = useWorkspaceStyles()
  const hosts = useDeviceExecutionHosts(bridge, project.id, pairedHostId, true, {
    expectedSubject: subject,
    apiOrigin
  })
  if (hosts.offlineProblem) {
    return (
      <Text accessibilityRole="alert" style={styles.error}>
        {hosts.offlineProblem}
      </Text>
    )
  }
  if (!hosts.data) {
    return <QueryFeedback query={hosts} />
  }
  const host = hosts.data[0]
  if (!host) {
    return (
      <Text style={styles.meta}>
        {t(
          'home.workspaceNoHosts',
          'Pair a computer in this workspace’s execution host settings and start orca project worker on that computer.'
        )}
      </Text>
    )
  }
  return (
    <HostDispatch
      {...props}
      host={host}
      key={[host.id, work.revision, props.execution.runs[0]?.runId].join(':')}
    />
  )
}

function HostDispatch({ task, execution, markdown, host }: Props & { host: DeviceExecutionHost }) {
  const { bridge, plan, work, action } = task
  const t = useMobileTranslation()
  const styles = useWorkspaceStyles()
  const [agent, setAgent] = useState<Dispatch['agent']>()
  const [verifier, setVerifier] = useState<Dispatch['verifier']>()
  const [parallel, setParallel] = useState<ParallelPlan>()
  const { configuration: config, runs } = execution
  const previous = config?.previous
  const resume = previous?.hostId === host.id && previous.canResume && host.capabilities?.rework
  const [start, setStart] = useState<'fresh' | 'worktree' | 'commit'>(resume ? 'worktree' : 'fresh')
  const [override, setOverride] = useState<ExecutionCheckout>()
  const checkout = override ?? config?.effective ?? {}
  const valid = start !== 'fresh' || ExecutionCheckoutSchema.safeParse(checkout).success
  const available: readonly Dispatch['agent'][] = host.capabilities?.agents ?? LegacyExecutionAgents
  const prior = start === 'worktree' && runs.find((r) => r.runId === previous?.runId)?.agent
  const selected = agent ?? (prior && available.includes(prior) ? prior : available[0])
  const choices =
    host.supportsVerification && selected !== 'pi'
      ? pair.filter((v) => v !== selected && available.includes(v))
      : []
  const starts: (typeof start)[] = ['fresh']
  if (previous && host.capabilities?.rework) {
    if (resume) {
      starts.push('worktree')
    }
    if (previous.headSha) {
      starts.push('commit')
    }
  }
  const eligible =
    supportsParallelDelivery(host) && work.criteria.length >= 2 && work.criteria.length <= 6
  const latest = runs[0]
  const retry =
    latest?.phase === 'failed' &&
    latest.verdict === 'exited' &&
    !latest.revocation &&
    latest.hostId === host.id &&
    latest.attempt === work.events.find((e) => e.action.kind === 'start')?.revision &&
    latest.parallel
      ? latest
      : undefined
  const locked = action.busy || !!(config && config.revision !== work.revision)
  const base = { planId: plan.id, hostId: host.id, expectedRevision: work.revision }
  const dispatch = (input: Dispatch) =>
    action.run(input, (requestId) => valueOf(bridge.dispatchPlanExecution({ ...input, requestId })))
  const serial = () => {
    if (!selected || !valid) {
      return
    }
    const input: Dispatch = {
      ...base,
      agent: selected,
      ...(verifier && { verifier }),
      ...(config && {
        start,
        ...(start === 'fresh' ? { checkout } : { previousRunId: previous?.runId })
      })
    }
    Alert.alert(
      t('home.workspaceDispatch', 'Dispatch task'),
      [
        plan.title + ' · v' + work.version,
        host.label + ' · ' + agentNames[selected] + (verifier ? ' → ' + agentNames[verifier] : ''),
        start === 'fresh'
          ? (input.checkout?.repositoryUrl ??
            t('home.workspacePairedFolder', 'Paired working folder'))
          : start === 'worktree'
            ? previous?.branch
            : previous?.headSha,
        input.checkout?.branch
      ]
        .filter(Boolean)
        .join('\n'),
      [
        { text: t('common.cancel', 'Cancel'), style: 'cancel' },
        { text: t('home.workspaceDispatch', 'Dispatch task'), onPress: () => void dispatch(input) }
      ]
    )
  }
  return (
    <View style={styles.group}>
      <Text style={styles.title}>
        {t('home.workspaceComputer', 'Execution computer')} · {host.label}
      </Text>
      {eligible && parallel ? (
        <SectionEditor
          task={task}
          retry={retry}
          value={parallel}
          change={setParallel}
          locked={locked}
          send={(verifier) =>
            void dispatch({
              ...base,
              parallel,
              agent: parallel.sections[0].agent,
              verifier,
              start: 'fresh',
              checkout: {}
            })
          }
        />
      ) : (
        <>
          {eligible && (
            <>
              {retry?.parallel && (
                <Action
                  primary
                  label={t('task.retry', 'Retry unfinished work')}
                  disabled={locked}
                  onPress={() =>
                    setParallel({
                      sections: retry.parallel?.plan.sections ?? [],
                      retryOf: retry.runId
                    })
                  }
                />
              )}
              <Action
                primary={!retry}
                label={t('task.split', 'Split document')}
                disabled={locked}
                onPress={() => setParallel({ sections: splitSections(work.criteria, markdown) })}
              />
            </>
          )}
          {available.length ? (
            <Choices
              label={t('task.single', 'Single agent')}
              options={available}
              value={selected}
              name={(v) => agentNames[v]}
              select={(v) => {
                setAgent(v)
                setVerifier(undefined)
              }}
            />
          ) : (
            <Text style={styles.meta}>
              {t('home.workspaceNoAgent', 'This computer reports no available agents.')}
            </Text>
          )}
          {!!choices.length && (
            <Choices
              label={t('task.verifier', 'Verification agent')}
              options={['none', ...choices] as const}
              value={verifier ?? 'none'}
              select={(v) => setVerifier(v === 'none' ? undefined : v)}
              name={(v) => (v === 'none' ? t('task.none', 'None') : agentNames[v])}
            />
          )}
          {previous && starts.length > 1 && (
            <Choices
              label={t('task.resume', 'Rework starting point')}
              options={starts}
              value={start}
              select={(next) => {
                setStart(next)
                setAgent(undefined)
                setVerifier(undefined)
              }}
              name={(v) => t('task.' + v, v)}
            />
          )}
          {config && start === 'fresh' && (
            <TaskGroup
              label={
                t('task.checkout', 'Repository for this run') +
                (valid
                  ? ' · ' +
                    (checkout.repositoryUrl ??
                      t('home.workspacePairedFolder', 'Paired working folder')) +
                    (checkout.branch ? ' · ' + checkout.branch : '')
                  : '')
              }
            >
              <TextField
                label={t('task.repo', 'Repository URL')}
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={2048}
                value={checkout.repositoryUrl ?? ''}
                onChangeText={(text) => {
                  const repositoryUrl = text
                    .trim()
                    .replace(/^git@([\w.-]+):(.+)$/, 'ssh://git@$1/$2')
                  setOverride({ ...checkout, repositoryUrl: repositoryUrl || undefined })
                }}
              />
              <TextField
                label={t('task.branch', 'Base branch')}
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={255}
                value={checkout.branch ?? ''}
                onChangeText={(text) =>
                  setOverride({ ...checkout, branch: text.trim() || undefined })
                }
              />
              <Action
                label={t('home.workspacePairedFolder', 'Paired working folder')}
                onPress={() => setOverride({})}
              />
              {override && (
                <Action
                  label={t('task.defaults', 'Restore defaults')}
                  onPress={() => setOverride(undefined)}
                />
              )}
            </TaskGroup>
          )}
          {!valid && (
            <Text accessibilityRole="alert" style={styles.error}>
              {t(
                'task.invalidRepo',
                'Use a credential-free HTTPS or Git SSH URL and a valid branch name.'
              )}
            </Text>
          )}
          {previous && start === 'fresh' && (checkout.repositoryUrl || checkout.branch) && (
            <Text style={styles.meta}>
              {t(
                'home.workspaceFresh',
                'This dispatch starts a new checkout from the base branch.'
              )}
            </Text>
          )}
          <Action
            label={t('home.workspaceDispatch', 'Dispatch task')}
            disabled={
              locked ||
              !valid ||
              !selected ||
              !available.includes(selected) ||
              !!(verifier && !choices.includes(verifier)) ||
              !starts.includes(start)
            }
            onPress={serial}
          />
        </>
      )}
    </View>
  )
}

function SectionEditor({
  task,
  value,
  change,
  locked,
  retry,
  send
}: {
  task: TaskContext
  value: ParallelPlan
  change: (value?: ParallelPlan) => void
  locked: boolean
  retry?: Run
  send: (verifier: 'codex' | 'claude') => void
}) {
  const { sections, retryOf } = value
  const { criteria } = task.work
  const styles = useWorkspaceStyles()
  const t = useMobileTranslation()
  const update = (i: number, patch: Partial<ParallelPlan['sections'][number]>) =>
    change({ sections: sections.map((s, n) => (i === n ? { ...s, ...patch } : s)) })
  const valid =
    sections.length === criteria.length &&
    ParallelPlanSchema.safeParse(value).success &&
    (!retryOf || retry?.runId === retryOf)
  const verifier = sections[0]?.agent === 'codex' ? 'claude' : 'codex'
  return (
    <View style={styles.group}>
      <Text style={styles.meta}>
        {t(
          'task.help',
          'One section per criterion. Agents use separate folders. The host merges delivery.md and submits it for human acceptance after review. No code changes.'
        )}
      </Text>
      {sections.map(({ agent, dependsOn }, i) => (
        <View key={criteria[i]} style={styles.panel}>
          <Text style={styles.body}>
            #{i + 1} · {criteria[i]}
          </Text>
          {!!retryOf && retry?.parallel?.progress[i].state === 'done' && (
            <Text style={styles.meta}>{t('task.reuse', 'Reuse result')}</Text>
          )}
          <Choices
            label={t('task.agent', 'Executor')}
            options={pair}
            value={agent}
            disabled={locked || !!retryOf}
            select={(v) => update(i, { agent: v })}
            name={(v) => agentNames[v]}
          />
          {i > 0 && (
            <View style={styles.row}>
              <Text style={styles.meta}>{t('task.wait', 'Wait for')}</Text>
              {criteria.slice(0, i).map((criterion, n) => (
                <Action
                  key={criterion}
                  label={'#' + (n + 1)}
                  disabled={locked || !!retryOf}
                  selected={dependsOn.includes(n)}
                  onPress={() =>
                    update(i, {
                      dependsOn: dependsOn.includes(n)
                        ? dependsOn.filter((d) => d !== n)
                        : [...dependsOn, n]
                    })
                  }
                />
              ))}
            </View>
          )}
        </View>
      ))}
      <Text style={styles.body}>
        {t('task.verifier', 'Verification agent')} · {agentNames[verifier]}
      </Text>
      {!valid && (
        <Text style={styles.error}>
          {t('task.invalid', 'Assign each agent an independent section.')}
        </Text>
      )}
      <Action
        primary
        label={t('task.start', 'Start parallel work')}
        disabled={locked || !valid}
        onPress={() => send(verifier)}
      />
      <Action label={t('common.cancel', 'Cancel')} disabled={locked} onPress={() => change()} />
    </View>
  )
}
