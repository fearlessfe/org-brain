import { updateTeam, memberName } from './TaskTeam'
import { useState } from 'react'
import { Text, View } from 'react-native'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import type {
  ContributionAction,
  ContributionSource,
  ContributionRow
} from '@orca-cloud/project-assistant-contract'
import { TextField } from '../components/composer-input/TextField'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { Action, QueryFeedback, useWorkspaceStyles } from './WorkspaceControls'
import {
  Choices,
  TaskGroup,
  type TaskContext,
  type ReviewData,
  type TaskState
} from './TaskControls'
import { WorkEvent } from './TaskActivity'
import { valueOf } from './workspace-service'
import { useWorkspacePage } from './workspace-queries'

type Props = { task: TaskContext; data: ReviewData }
type Rating = Extract<ContributionAction, { kind: 'rate' }>
const grades = ['insufficient', 'needs-improvement', 'meets', 'exceeds'] as const

type Evidence = {
  id: string
  title: string
  source: ContributionSource
  dimensions: Rating['dimension'][]
}
function RatingForm({ task, data, events }: Props & { events: TaskState['events'] }) {
  const t = useMobileTranslation()
  const styles = useWorkspaceStyles()
  const room = data.evidenceRoomId ?? data.roomId
  const { subject, bridge } = task
  const version = task.plan.currentVersion
  const messages = useWorkspacePage(['reviewMessages', room], (cursor) =>
    bridge.listMessages({ conversationId: room, direction: 'latest', limit: 30, cursor })
  )
  const [id, setId] = useState('')
  const [dimension, setDimension] = useState<Rating['dimension']>('decision')
  const [grade, setGrade] = useState<Rating['grade']>('insufficient')
  const [reason, setReason] = useState('')
  const allowed = (actor: ReviewData['owner']) =>
    data.members.includes(actor) &&
    (subject === actor || subject === data.owner || subject === data.reviewer)
  const options: Evidence[] = []
  for (const m of messages.data?.pages.flatMap((p) => p.items) ?? []) {
    if (m.author.kind === 'user' && allowed(m.author.subject)) {
      options.push({
        id: m.id,
        title: memberName(data, m.author.subject) + ' · ' + m.text.slice(0, 120),
        source: { kind: 'message', messageId: m.id },
        dimensions: ['decision', 'risk']
      })
    }
  }
  for (const e of events) {
    if (
      e.version !== version ||
      !allowed(e.actor) ||
      data.automatedSubmissions.includes(e.revision)
    ) {
      continue
    }
    const k = e.action.kind
    const area =
      k === 'submit'
        ? 'delivery'
        : k === 'inspect'
          ? 'inspection'
          : ['approve', 'defer', 'request-changes'].includes(k)
            ? 'decision'
            : null
    if (area) {
      options.push({
        id: String(e.revision),
        title: '#' + e.revision + ' · ' + memberName(data, e.actor) + ' · ' + t('task.' + k, k),
        source: { kind: 'work', revision: e.revision },
        dimensions: [area]
      })
    }
  }
  const selected = options.find((o) => o.id === id)
  return (
    <View style={styles.group}>
      <Text style={styles.meta}>
        {t(
          'task.source',
          'Choose a member message or activity. Automatic submissions are excluded.'
        )}
      </Text>
      <QueryFeedback query={messages} />
      {options.map((o) => (
        <Action
          key={o.id}
          label={o.title}
          selected={id === o.id}
          onPress={() => {
            if (id !== o.id) {
              setId(o.id)
              setDimension(o.dimensions[0])
              setGrade('insufficient')
              setReason('')
            }
          }}
        />
      ))}
      {messages.hasNextPage && (
        <Action label={t('task.more', 'Load more')} onPress={() => void messages.fetchNextPage()} />
      )}
      {selected && (
        <>
          <Choices
            label={t('task.dimension', 'Contribution')}
            options={selected.dimensions}
            name={(v) => t('task.' + v, v)}
            value={dimension}
            select={setDimension}
          />
          <Choices
            label={t('task.grade', 'Grade')}
            options={grades}
            name={(v) => t('task.' + v, v)}
            value={grade}
            select={setGrade}
          />
          <TextField
            multiline
            maxLength={4000}
            label={t('task.reason', 'Reason')}
            value={reason}
            onChangeText={setReason}
          />
          <Action
            primary
            label={t('task.rate', 'Publish rating')}
            disabled={task.action.busy || !reason.trim()}
            onPress={async () => {
              if (
                await updateTeam(task, {
                  kind: 'rate',
                  source: selected.source,
                  dimension,
                  grade,
                  version,
                  reason
                })
              ) {
                setId('')
                setReason('')
              }
            }}
          />
        </>
      )}
    </View>
  )
}

function Source({ task, source }: { task: TaskContext; source: ContributionSource }) {
  const t = useMobileTranslation()
  const styles = useWorkspaceStyles()
  const result = useQuery({
    queryKey: ['source', task.plan.id, source],
    queryFn: async () => {
      if (source.kind === 'message') {
        return (await valueOf(task.bridge.getMessage({ messageId: source.messageId }))).text
      }
      const page = await valueOf(
        task.bridge.getPlanWork({ planId: task.plan.id, before: source.revision + 1 })
      )
      return page.events.find((e) => e.revision === source.revision) ?? null
    }
  })
  if (!result.isSuccess) {
    return <QueryFeedback query={result} />
  }
  if (!result.data) {
    return <Text style={styles.meta}>{t('task.unavailable', 'Source unavailable')}</Text>
  }
  return typeof result.data === 'string' ? (
    <Text selectable style={styles.body}>
      {result.data}
    </Text>
  ) : (
    <WorkEvent event={result.data} task={task} />
  )
}

function History({ task, data, reviewId }: Props & { reviewId: string }) {
  const styles = useWorkspaceStyles()
  const t = useMobileTranslation()
  const page = useInfiniteQuery({
    queryKey: ['ratings', reviewId],
    initialPageParam: undefined,
    queryFn: ({ pageParam }: { pageParam?: number }) =>
      valueOf(
        task.bridge.listContributionHistory({
          projectId: task.project.id,
          planId: task.plan.id,
          reviewId,
          before: pageParam
        })
      ),
    getNextPageParam: (p) => p.nextBefore ?? undefined
  })
  return (
    <>
      <QueryFeedback query={page} />
      {page.data?.pages
        .flatMap((p) => p.history)
        .map((h) => (
          <Text key={h.revision} style={styles.body}>
            #{h.revision} · {memberName(data, h.actor)} · {t('task.' + h.kind, h.kind)} ·{' '}
            {h.grade && t('task.' + h.grade, h.grade)}
            {'\n'}
            {h.reason}
          </Text>
        ))}
      {page.hasNextPage && (
        <Action label={t('task.more', 'Load more')} onPress={() => void page.fetchNextPage()} />
      )}
    </>
  )
}

function Rating({ task, data, review: r }: Props & { review: ContributionRow }) {
  const t = useMobileTranslation()
  const styles = useWorkspaceStyles()
  const { subject } = task
  const dispute = r.status === 'published' && subject === r.subject
  const resolve =
    r.status === 'disputed' &&
    (subject === data.owner || subject === data.reviewer) &&
    subject !== r.subject &&
    subject !== r.evaluator
  const [grade, setGrade] = useState<Rating['grade'] | 'withdrawn'>(r.grade ?? 'withdrawn')
  const [reason, setReason] = useState('')
  const input = { reviewId: r.id, expectedRevision: r.revision, reason }
  return (
    <View style={styles.panel}>
      <Text style={styles.body}>
        {memberName(data, r.subject)} · {t('task.' + r.dimension, r.dimension)} ·{' '}
        {r.grade && t('task.' + r.grade, r.grade)}
      </Text>
      <Text style={styles.meta}>
        {r.self ? t('task.self', 'Self') : memberName(data, r.evaluator)} ·{' '}
        {t('task.version', 'v{{version}}', { version: r.version })} ·{' '}
        {t('task.' + r.status, r.status)}
      </Text>
      <Text selectable style={styles.body}>
        {r.reason}
      </Text>
      <TaskGroup label={t('task.original', 'View source')}>
        <Source task={task} source={r.source} />
      </TaskGroup>
      <TaskGroup label={t('task.history', 'Rating history')}>
        <History task={task} data={data} reviewId={r.id} />
      </TaskGroup>
      {task.project.status === 'active' && (dispute || resolve) && (
        <TaskGroup
          label={
            dispute ? t('task.dispute', 'Dispute rating') : t('task.resolve', 'Resolve dispute')
          }
        >
          {resolve && (
            <Choices
              label={t('task.grade', 'Grade')}
              options={[...grades, 'withdrawn'] as const}
              value={grade}
              select={setGrade}
              name={(v) => t('task.' + v, v)}
            />
          )}
          <TextField
            label={t('task.reason', 'Reason')}
            maxLength={4000}
            value={reason}
            onChangeText={setReason}
          />
          <Action
            label={t('task.confirm', 'Confirm')}
            disabled={task.action.busy || !reason.trim()}
            onPress={() =>
              void updateTeam(
                task,
                dispute
                  ? { kind: 'dispute', ...input }
                  : { kind: 'resolve', ...input, grade: grade === 'withdrawn' ? null : grade }
              )
            }
          />
        </TaskGroup>
      )}
    </View>
  )
}

export function TaskReviews({ task, data, events }: Props & { events: TaskState['events'] }) {
  const styles = useWorkspaceStyles()
  const t = useMobileTranslation()
  const [picks, pick] = useState<Record<string, Rating['grade']>>({})
  const drafts = data.drafts?.filter((d) => d.version === task.plan.currentVersion) ?? []
  const selections = drafts
    .filter((d) => picks[d.id])
    .map((d) => ({ id: d.id, grade: picks[d.id] }))
  return (
    <>
      {task.project.status === 'active' && (
        <>
          <TaskGroup label={t('task.addRating', 'Rate a contribution')}>
            <RatingForm task={task} data={data} events={events} />
          </TaskGroup>
          {data.draftStatus && (
            <Text style={styles.meta}>{t('task.preparing', 'Preparing suggested ratings…')}</Text>
          )}
          {!!drafts.length && (
            <TaskGroup label={t('task.suggestions', 'Suggested ratings')}>
              {drafts.map((d) => (
                <View key={d.id} style={styles.panel}>
                  <Action
                    label={
                      memberName(data, d.subject) +
                      ' · ' +
                      t('task.' + d.dimension, d.dimension) +
                      ' · ' +
                      d.quote
                    }
                    selected={!!picks[d.id]}
                    onPress={() =>
                      pick((current) => {
                        const next = { ...current }
                        if (next[d.id]) {
                          delete next[d.id]
                        } else {
                          next[d.id] = d.grade
                        }
                        return next
                      })
                    }
                  />
                  <TaskGroup label={t('task.original', 'View source')}>
                    <Source task={task} source={d.source} />
                  </TaskGroup>
                  {picks[d.id] && (
                    <Choices
                      label={t('task.grade', 'Grade')}
                      options={grades}
                      value={picks[d.id]}
                      select={(v) => pick({ ...picks, [d.id]: v })}
                      name={(v) => t('task.' + v, v)}
                    />
                  )}
                </View>
              ))}
              <Action
                disabled={task.action.busy || !selections.length}
                label={t('task.publish', 'Publish selected') + ' · ' + selections.length}
                onPress={() => void updateTeam(task, { kind: 'confirm-drafts', selections })}
              />
            </TaskGroup>
          )}
        </>
      )}
      {data.reviews.map((r) => (
        <Rating key={r.id + ':' + r.revision} review={r} task={task} data={data} />
      ))}
      <TaskGroup label={t('task.summary', 'Contribution summary')}>
        {data.summary.map((r) => (
          <Text key={[r.subject, r.dimension, r.grade, r.self].join('-')} style={styles.body}>
            {memberName(data, r.subject)} · {t('task.' + r.dimension, r.dimension)} ·{' '}
            {t('task.' + r.grade, r.grade)} ·{' '}
            {r.self ? t('task.self', 'Self') : t('task.peer', 'Peer')} ×{r.count}
          </Text>
        ))}
      </TaskGroup>
    </>
  )
}
