import { useState } from 'react'
import { Text, View } from 'react-native'
import type { WorkAction, DeliverableSubmission } from '@orca-cloud/project-assistant-contract'
import { TextField } from '../components/composer-input/TextField'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { Action, useWorkspaceStyles } from './WorkspaceControls'
import { Choices, TaskGroup, type TaskState, type TaskContext, type Run } from './TaskControls'
import { agentNames } from './TaskDispatch'
import { RevisionPreview } from './TaskFiles'

export type ChangeWork = (step: WorkAction) => Promise<boolean>
export function ExecutionResult({
  run,
  host,
  criteria
}: {
  run: Run
  host: string
  criteria?: string[]
}) {
  const t = useMobileTranslation()
  const styles = useWorkspaceStyles()
  const job = run.parallel
  const status = (s: string) => t('home.workspaceStage.' + s, s)
  return (
    <View style={styles.panel}>
      <Text style={styles.title}>
        {job ? agentNames.codex + ' + ' + agentNames.claude : agentNames[run.agent]}
        {run.verifier ? ' → ' + agentNames[run.verifier] : ''}
      </Text>
      <Text style={styles.meta}>
        {host} · #{run.attempt} · {status(run.phase)} · {status(run.verdict)}
      </Text>
      <Text selectable style={styles.meta}>
        {run.runId}
      </Text>
      {run.revocation && (
        <Text style={run.revocation.stopConfirmed ? styles.meta : styles.error}>
          {run.revocation.stopConfirmed
            ? t('home.workspaceRunStoppedAfterRevocation', 'Stopped after revocation')
            : t('home.workspaceRunRevokedAwaitingStop', 'Revoked — waiting for local stop')}
        </Text>
      )}
      {job?.plan.sections.map(({ agent, dependsOn }, i) => {
        const item = job.progress[i]
        const waiting = dependsOn.some((n) => job.progress[n].state !== 'done')
        const label =
          item.state === 'done'
            ? t('task.done', 'Completed')
            : item.state === 'failed'
              ? status('failed')
              : run.phase === 'failed'
                ? t('task.stopped', 'Unfinished')
                : item.state === 'running'
                  ? status('running')
                  : waiting
                    ? t('task.blocked', 'Waiting for prerequisites')
                    : status('queued')
        return (
          <View key={run.runId + '-' + (i + 1)} style={styles.group}>
            <Text style={item.state === 'failed' ? styles.error : styles.body}>
              #{i + 1} · {agentNames[agent]}
              {dependsOn.length
                ? ' ← ' + dependsOn.map((n) => '#' + (n + 1)).join(', ')
                : ''} ·{' '}
              {label}
            </Text>
            {criteria && <Text style={styles.meta}>{criteria[i]}</Text>}
            {item.state === 'failed' && (
              <Text selectable style={styles.error}>
                {item.reason}
              </Text>
            )}
            {item.state === 'done' && (
              <TaskGroup label={t('task.readSection', 'Read section') + ' ' + (i + 1)}>
                <Text selectable style={styles.body}>
                  {item.text}
                </Text>
              </TaskGroup>
            )}
          </View>
        )
      })}
      {run.phase === 'running' && job?.progress.every((p) => p.state === 'done') && (
        <Text style={styles.meta}>{t('task.merging', 'Merging and reviewing…')}</Text>
      )}
      {job?.plan.retryOf && (
        <Text selectable style={styles.meta}>
          {t('task.retrySource', 'Retry of')} {job.plan.retryOf}
        </Text>
      )}
      {run.artifact && (
        <TaskGroup label={t('task.artifact', 'Delivery')}>
          <Text selectable style={styles.body}>
            {run.artifact}
          </Text>
        </TaskGroup>
      )}
      {run.evidence && (
        <TaskGroup
          initial={run.phase === 'failed'}
          label={t('task.evidence', 'Evidence and findings')}
        >
          <Text selectable style={styles.body}>
            {run.evidence}
          </Text>
        </TaskGroup>
      )}
    </View>
  )
}

export function WorkEvent({
  event,
  task
}: {
  event: TaskState['events'][number]
  task: TaskContext
}) {
  const styles = useWorkspaceStyles()
  const t = useMobileTranslation()
  const a = event.action
  return (
    <View style={styles.panel}>
      <Text style={styles.meta}>
        #{event.revision} · {t('task.version', 'v{{version}}', { version: event.version })} ·{' '}
        {a.kind === 'start' ? t('task.workStarted', 'Start work') : t('task.' + a.kind, a.kind)} ·{' '}
        {new Date(event.at).toLocaleString()}
      </Text>
      {'reason' in a && (
        <Text selectable style={styles.body}>
          {a.reason}
        </Text>
      )}
      {a.kind === 'approve' && <Text style={styles.body}>{a.criteria.join('\n')}</Text>}
      {a.kind === 'submit' && (
        <>
          <Text selectable style={styles.body}>
            {a.artifact}
          </Text>
          <Text selectable style={styles.body}>
            {a.evidence}
          </Text>
          {!!event.gitDelivery && (
            <Text selectable style={styles.meta}>
              {[event.gitDelivery.branch, event.gitDelivery.headSha, event.gitDelivery.reviewUrl]
                .filter(Boolean)
                .join('\n')}
            </Text>
          )}
          {a.deliverables?.map((d: DeliverableSubmission) => (
            <RevisionPreview key={d.revisionId} bridge={task.bridge} revisionId={d.revisionId} />
          ))}
        </>
      )}
      {a.kind === 'inspect' &&
        a.checks.map((c) => (
          <Text key={c.criterion} selectable style={c.passed ? styles.body : styles.error}>
            #{a.submission} · {c.criterion}
            {'\n'}
            {c.passed ? t('task.pass', 'Pass') : t('task.fail', 'Return for rework')} · {c.note}
          </Text>
        ))}
    </View>
  )
}

const marks = ['pass', 'fail'] as const
export function useInspectionDraft() {
  return useState<{ criterion: string; passed?: boolean; note: string }[]>()
}

export function Inspection({
  task,
  change,
  draft
}: {
  task: TaskContext
  change: ChangeWork
  draft?: ReturnType<typeof useInspectionDraft>
}) {
  const { work, action } = task
  const { submission } = work
  const t = useMobileTranslation()
  const styles = useWorkspaceStyles()
  const local = useInspectionDraft()
  const [saved, setChecks] = draft ?? local
  const empty = work.criteria.map((criterion) => ({ criterion, passed: undefined, note: '' }))
  const checks = saved ?? empty
  const update = (i: number, patch: Partial<(typeof checks)[number]>) =>
    setChecks((all) => (all ?? empty).map((entry, n) => (n === i ? { ...entry, ...patch } : entry)))
  const entry = work.events.find((e) => e.revision === submission)
  if (!entry || entry.action.kind !== 'submit' || submission === null) {
    return null
  }
  const complete = checks.length > 0 && checks.every((c) => c.passed !== undefined && c.note.trim())
  const reject = checks.some((c) => c.passed === false)
  return (
    <View style={styles.group}>
      <Text style={styles.title}>
        {t('task.inspect', 'Inspect delivery')} #{submission}
      </Text>
      <WorkEvent task={task} event={entry} />
      {checks.map(({ criterion, passed, note }, i) => (
        <View key={criterion} style={styles.panel}>
          <Text style={styles.body}>
            {i + 1}. {criterion}
          </Text>
          <Choices
            label={t('task.verdict', 'Result')}
            options={marks}
            value={passed === undefined ? undefined : passed ? 'pass' : 'fail'}
            name={(v) => t('task.' + v, v)}
            select={(v) => update(i, { passed: v === 'pass' })}
          />
          <TextField
            multiline
            maxLength={4000}
            label={t('task.notes', 'Inspection notes')}
            value={note}
            onChangeText={(value) => update(i, { note: value })}
          />
        </View>
      ))}
      <Action
        primary
        label={reject ? t('task.fail', 'Return for rework') : t('task.accept', 'Accept delivery')}
        disabled={action.busy || !complete}
        onPress={() =>
          void change({
            kind: 'inspect',
            submission,
            checks: checks.map((c) => ({ ...c, passed: c.passed === true }))
          })
        }
      />
    </View>
  )
}
