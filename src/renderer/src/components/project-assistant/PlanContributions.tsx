import { useState } from 'react'
import type { OperationOutput } from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import { AssistantResource } from './AssistantFeedback'
import { WorkChoice, WorkTextField } from './PlanWorkFields'
import { actorLabel } from './TeamMembership'
import { planWorkLabel as workLabel } from './plan-work-labels'
import { teamWorkLabel as t } from './team-work-labels'
import {
  RatingForm,
  type ContributionProps as Props,
  gradeOptions,
  grades,
  dimensionName
} from './ContributionRatingForm'
import { PlanWorkActivity } from './PlanWorkActivity'
type Data = OperationOutput<'getContributionReview'>
export function PlanContributions(props: Props) {
  const { data, state, store } = props
  const [rating, setRating] = useState(false)
  const [evidenceId, setEvidenceId] = useState<string | null>(null)
  const [openId, setOpen] = useState<string | null>(null)
  return (
    <section className="space-y-3 border-t border-border pt-3" aria-label={t('ratings')}>
      <h4 className="font-medium">{t('ratings')}</h4>
      {state.selectedProject?.status === 'active' && (
        <details onToggle={(event) => setRating(event.currentTarget.open)}>
          <summary>{t('recordRating')}</summary>
          {rating && <RatingForm {...props} />}
        </details>
      )}
      <ol className="space-y-2">
        {data.reviews.map((review) => (
          <li className="space-y-2 border-t border-border pt-2" key={review.id}>
            <p className="break-words">
              {actorLabel(review.subject, state)} · {dimensionName(review.dimension)} ·{' '}
              {review.grade ? workLabel(review.grade) : t('withdrawn')}
            </p>
            <p className="text-xs text-muted-foreground">
              {review.self ? workLabel('self') : t('peerRating')} ·{' '}
              {actorLabel(review.evaluator, state)} · v{review.version} · {t(review.status)}
            </p>
            <p className="whitespace-pre-wrap break-words">{review.reason}</p>
            {review.source.kind === 'message' ? (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => {
                  if (review.source.kind === 'message') {
                    void store.showSource(review.source)
                  }
                }}
              >
                {t('openEvidence')}
              </Button>
            ) : (
              <WorkEvidence
                open={evidenceId === review.id}
                toggle={() => setEvidenceId(evidenceId === review.id ? null : review.id)}
                planId={props.version.planId}
                revision={review.source.revision}
                state={state}
                store={store}
              />
            )}
            <Button
              variant="ghost"
              size="xs"
              aria-expanded={review.id === openId}
              onClick={() => {
                if (openId === review.id) {
                  setOpen(null)
                } else {
                  setOpen(review.id)
                  void store.loadContributionHistory(review.id)
                }
              }}
            >
              {t('ratingHistory')}
            </Button>
            {openId === review.id && (
              <AssistantResource
                resource={state.contributionHistory}
                retry={() => void store.loadContributionHistory(review.id)}
              >
                {(h) =>
                  h.reviewId === review.id && (
                    <>
                      <ol>
                        {h.history.map((item) => (
                          <li key={item.revision} className="space-y-1 py-1">
                            <p>
                              {t(item.kind)} · {actorLabel(item.actor, state)} ·{' '}
                              {new Date(item.at).toLocaleString()}
                            </p>
                            <p>
                              {item.grade && `${workLabel(item.grade)} · `}
                              {item.reason}
                            </p>
                          </li>
                        ))}
                      </ol>
                      {h.nextBefore !== null && (
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => void store.loadContributionHistory(review.id, true)}
                        >
                          {workLabel('more')}
                        </Button>
                      )}
                    </>
                  )
                }
              </AssistantResource>
            )}
            {state.selectedProject?.status === 'active' && (
              <ReviewDecision {...props} key={review.revision} review={review} />
            )}
          </li>
        ))}
      </ol>
      {data.nextBefore !== null && (
        <Button size="sm" variant="ghost" onClick={() => void store.loadReviews(true)}>
          {t('olderRatings')}
        </Button>
      )}
      <details>
        <summary>{t('summary')}</summary>
        <p className="py-1 text-xs text-muted-foreground">{t('summaryHelp')}</p>
        {data.summary.length === 0 ? (
          <p className="py-2 text-sm text-muted-foreground">{t('noRatings')}</p>
        ) : (
          <ul className="py-2">
            {data.summary.map((r) => (
              <li className="break-words" key={[r.subject, r.dimension, r.grade, r.self].join('/')}>
                {actorLabel(r.subject, state)} · {dimensionName(r.dimension)} ·{' '}
                {r.self ? workLabel('self') : t('peerRating')} · {workLabel(r.grade)} × {r.count}
              </li>
            ))}
          </ul>
        )}
      </details>
      <Button size="xs" variant="ghost" onClick={() => void store.loadReviews()}>
        {t('refreshRatings')}
      </Button>
    </section>
  )
}
function ReviewDecision({
  data,
  state,
  store,
  version,
  review
}: Props & { review: Data['reviews'][number] }) {
  const [reason, setReason] = useState('')
  const [grade, setGrade] = useState<Data['reviews'][number]['grade']>(review.grade)
  const subject =
    state.session.kind === 'ready' && state.session.value.kind === 'signed-in'
      ? state.session.value.subject
      : null
  const dispute = review.status === 'published' && subject === review.subject
  const resolve =
    review.status === 'disputed' &&
    (subject === data.owner || subject === data.reviewer) &&
    subject !== review.subject &&
    subject !== review.evaluator
  if (!dispute && !resolve) {
    return null
  }
  return (
    <details>
      <summary>{t(dispute ? 'disputeAction' : 'resolveAction')}</summary>
      <div className="space-y-2 py-2">
        {resolve && (
          <WorkChoice
            title={workLabel('grade')}
            value={grade ?? 'withdraw'}
            options={[...gradeOptions(), { value: 'withdraw', label: t('withdrawRating') }]}
            change={(v) => {
              setGrade(grades.find((item) => item === v) ?? null)
            }}
          />
        )}
        <WorkTextField title={t('reviewReason')} value={reason} set={setReason} />
        <Button
          size="sm"
          disabled={!reason.trim() || state.pending !== null}
          onClick={() => {
            const input = { reviewId: review.id, expectedRevision: review.revision, reason }
            void store.mutatePlan(
              version.planId,
              dispute ? { kind: 'dispute', ...input } : { kind: 'resolve', ...input, grade }
            )
          }}
        >
          {t(dispute ? 'submitDispute' : 'submitResolution')}
        </Button>
      </div>
    </details>
  )
}

function WorkEvidence({
  planId,
  revision,
  state,
  store,
  open,
  toggle
}: Pick<Props, 'state' | 'store'> & {
  planId: Props['version']['planId']
  revision: number
  open: boolean
  toggle: () => void
}) {
  return (
    <div>
      <Button
        variant="ghost"
        size="xs"
        aria-expanded={open}
        onClick={() => {
          toggle()
          if (!open) {
            void store.loadWorkEvidence(planId, revision)
          }
        }}
      >
        {t('activityReference')} #{revision}
      </Button>
      {open && (
        <AssistantResource
          resource={state.workEvidence}
          retry={() => void store.loadWorkEvidence(planId, revision)}
        >
          {(value) =>
            value.planId === planId &&
            value.revision === revision &&
            value.event && (
              <ol>
                <PlanWorkActivity event={value.event} store={store} />
              </ol>
            )
          }
        </AssistantResource>
      )}
    </div>
  )
}
