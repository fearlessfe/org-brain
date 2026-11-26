import { useEffect, useState } from 'react'
import type {
  OperationInput,
  OperationOutput,
  PlanVersion
} from '@orca-cloud/project-assistant-contract'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { Button } from '@/components/ui/button'
import { AssistantResource } from './AssistantFeedback'
import { WorkChoice, WorkTextField } from './PlanWorkFields'
import { actorLabel } from './TeamMembership'
import { planWorkLabel as workLabel } from './plan-work-labels'
import { teamWorkLabel } from './team-work-labels'

type Data = OperationOutput<'getContributionReview'>
type Action = OperationInput<'updateContributionReview'>['action']
type Rating = Extract<Action, { kind: 'rate' }>
export type ContributionProps = {
  data: Data
  version: PlanVersion
  state: AssistantState
  store: ProjectAssistantStore
}
export const grades = ['insufficient', 'needs-improvement', 'meets', 'exceeds'] as const
export const gradeOptions = () => grades.map((value) => ({ value, label: workLabel(value) }))
export const dimensionName = (key: Rating['dimension']) =>
  key === 'risk' || key === 'decision' ? workLabel(key) : teamWorkLabel(key)
type Evidence = {
  value: string
  label: string
  source: Rating['source']
  subject: string
  version: number
  dimensions: Rating['dimension'][]
}

export function RatingForm({ data, version, state, store }: ContributionProps) {
  const [selection, setSelection] = useState('')
  const [dimension, setDimension] = useState<Rating['dimension']>('decision')
  const [grade, setGrade] = useState<Rating['grade']>('insufficient')
  const [reason, setReason] = useState('')
  const session = state.session.kind === 'ready' ? state.session.value : null
  const roomId = data.evidenceRoomId ?? data.roomId
  const loadRemoteRoom = state.conversationId !== roomId
  useEffect(() => {
    if (loadRemoteRoom) {
      void store.loadReviewMessages(roomId)
    }
  }, [loadRemoteRoom, store, roomId])
  const messages = loadRemoteRoom
    ? state.reviewMessages.kind === 'ready' && state.reviewMessages.value.roomId === roomId
      ? state.reviewMessages.value
      : null
    : state.messages.kind === 'ready'
      ? state.messages.value
      : null
  if (session?.kind !== 'signed-in') {
    return null
  }
  const mayRate = (actor: string) =>
    actor === session.subject || data.owner === session.subject || data.reviewer === session.subject
  const sources: Evidence[] = []
  if (messages) {
    for (const m of messages.items) {
      if (
        m.author.kind !== 'user' ||
        !mayRate(m.author.subject) ||
        !data.members.includes(m.author.subject)
      ) {
        continue
      }
      sources.push({
        value: m.id,
        label: `${actorLabel(m.author.subject, state)} · ${m.text.slice(0, 120)}`,
        source: { kind: 'message', messageId: m.id },
        subject: m.author.subject,
        version: version.version,
        dimensions: ['decision', 'risk']
      })
    }
  }
  if (state.planWork.kind === 'ready' && state.planWork.value.planId === version.planId) {
    for (const event of state.planWork.value.events) {
      if (
        !data.members.includes(event.actor) ||
        !mayRate(event.actor) ||
        event.version !== version.version ||
        data.automatedSubmissions.includes(event.revision)
      ) {
        continue
      }
      const kind = event.action.kind
      const area =
        kind === 'submit'
          ? 'delivery'
          : kind === 'inspect'
            ? 'inspection'
            : ['approve', 'defer', 'request-changes'].includes(kind)
              ? 'decision'
              : null
      if (area) {
        sources.push({
          value: String(event.revision),
          label: `#${event.revision} · ${workLabel(kind)} · ${actorLabel(event.actor, state)}`,
          source: { kind: 'work', revision: event.revision },
          subject: event.actor,
          version: event.version,
          dimensions: [area]
        })
      }
    }
  }
  const selected = sources.find((s) => s.value === selection)
  const chosenDimension = selected?.dimensions.includes(dimension)
    ? dimension
    : selected?.dimensions[0]
  return (
    <form
      className="space-y-3 py-2"
      onSubmit={async (e) => {
        e.preventDefault()
        if (
          selected &&
          chosenDimension &&
          (await store.mutatePlan(version.planId, {
            kind: 'rate',
            dimension: chosenDimension,
            grade,
            reason,
            source: selected.source,
            version: selected.version
          }))
        ) {
          setSelection('')
          setReason('')
        }
      }}
    >
      <p className="text-xs text-muted-foreground">{teamWorkLabel('evidenceHelp')}</p>
      <WorkChoice
        title={teamWorkLabel('contributionEvidence')}
        value={selected?.value ?? ''}
        options={sources}
        change={setSelection}
      />
      {loadRemoteRoom && state.reviewMessages.kind === 'error' && (
        <AssistantResource
          resource={state.reviewMessages}
          retry={() => void store.loadReviewMessages(roomId)}
        >
          {() => null}
        </AssistantResource>
      )}
      {messages?.nextCursor && (
        <Button
          size="xs"
          type="button"
          variant="ghost"
          onClick={() =>
            void (loadRemoteRoom
              ? store.loadReviewMessages(roomId, true)
              : store.loadMessages(true))
          }
        >
          {workLabel('older')}
        </Button>
      )}
      {state.planWork.kind === 'ready' && state.planWork.value.nextBefore !== null && (
        <Button
          size="xs"
          type="button"
          variant="ghost"
          onClick={() => void store.loadPlanWork(true)}
        >
          {workLabel('more')}
        </Button>
      )}
      {selected && (
        <>
          <p>
            {teamWorkLabel('contributor')} · {actorLabel(selected.subject, state)}
          </p>
          <WorkChoice
            title={workLabel('dimension')}
            value={chosenDimension ?? ''}
            options={selected.dimensions.map((value) => ({ value, label: dimensionName(value) }))}
            change={(v) => {
              const item = selected.dimensions.find((d) => d === v)
              if (item) {
                setDimension(item)
              }
            }}
          />
          <WorkChoice
            title={workLabel('grade')}
            value={grade}
            options={gradeOptions()}
            change={(v) => {
              const g = grades.find((item) => item === v)
              if (g) {
                setGrade(g)
              }
            }}
          />
          <WorkTextField title={teamWorkLabel('evaluationReason')} value={reason} set={setReason} />
          <Button size="sm" type="submit" disabled={state.pending !== null || !reason.trim()}>
            {teamWorkLabel('publishRating')}
          </Button>
        </>
      )}
    </form>
  )
}
