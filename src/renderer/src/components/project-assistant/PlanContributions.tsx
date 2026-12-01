import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useEffect, useState } from 'react'
import type { OperationOutput } from '@orca-cloud/project-assistant-contract'
import { installWindowVisibilityTimeoutPoller } from '@/lib/window-activity/window-visibility-timeout-poller'
import { Button } from '@/components/ui/button'
import { AssistantResource } from './AssistantFeedback'
import { WorkChoice, WorkTextField } from './PlanWorkFields'
import { actorLabel } from './TeamMembership'
import { planWorkLabel as workLabel } from './plan-work-labels'
import { teamWorkLabel } from './team-work-labels'
import {
  RatingForm,
  type ContributionProps as Props,
  gradeOptions,
  grades,
  dimensionName
} from './ContributionRatingForm'
import { WorkEvidence } from './WorkEvidence'
import { ContributionDraftChecklist } from './ContributionDraftChecklist'
type Data = OperationOutput<'getContributionReview'>
export function PlanContributions(props: Props) {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const { data, state, store } = props
  const [rating, setRating] = useState(false)
  const [evidenceId, setEvidenceId] = useState<string | null>(null)
  const [openId, setOpen] = useState<string | null>(null)
  const revision = state.planWork.kind === 'ready' ? state.planWork.value : null
  const milestone =
    revision?.planId === props.version.planId &&
    revision.version === props.version.version &&
    (revision.stage === 'approved' || revision.stage === 'accepted' || revision.stage === 'ready')
      ? revision.revision
      : null
  useEffect(() => {
    if (milestone !== null) {
      void store.loadReviews()
    }
  }, [milestone, store])
  useEffect(() => {
    if (!data.draftStatus) {
      return undefined
    }
    return installWindowVisibilityTimeoutPoller({
      run: () => store.loadReviews(),
      getDelayMs: () => (data.draftStatus === 'retrying' ? 30_000 : 3_000)
    })
  }, [data.draftStatus, store])
  const versionDrafts = data.drafts?.filter((d) => d.version === props.version.version) ?? []
  return (
    <section
      className="space-y-3 border-t border-border pt-3"
      aria-label={teamWorkLabel('ratings')}
    >
      <h4 className="font-medium">{teamWorkLabel('ratings')}</h4>
      {data.draftStatus && (
        <p role="status" className="text-xs text-muted-foreground">
          {teamWorkLabel(data.draftStatus)}
        </p>
      )}
      {state.selectedProject?.status === 'active' && versionDrafts.length > 0 && (
        <ContributionDraftChecklist
          {...props}
          drafts={versionDrafts}
          key={`${props.version.planId}/${props.version.version}`}
        />
      )}
      {state.selectedProject?.status === 'active' && (
        <details onToggle={(event) => setRating(event.currentTarget.open)}>
          <summary>{teamWorkLabel('recordRating')}</summary>
          {rating && <RatingForm {...props} />}
        </details>
      )}
      <ol className="space-y-2">
        {data.reviews.map((review) => (
          <li className="space-y-2 border-t border-border pt-2" key={review.id}>
            <p className="break-words">
              {actorLabel(review.subject, state)} · {dimensionName(review.dimension)} ·{' '}
              {review.grade ? workLabel(review.grade) : teamWorkLabel('withdrawn')}
            </p>
            <p className="text-xs text-muted-foreground">
              {review.self ? workLabel('self') : teamWorkLabel('peerRating')} ·{' '}
              {actorLabel(review.evaluator, state)} ·{' '}
              {t('projectAssistant.versionTag', 'v{{version}}', { version: review.version })} ·{' '}
              {teamWorkLabel(review.status)}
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
                {teamWorkLabel('openEvidence')}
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
              {teamWorkLabel('ratingHistory')}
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
                              {teamWorkLabel(item.kind)} · {actorLabel(item.actor, state)} ·{' '}
                              {new Date(item.at).toLocaleString(intlLocale)}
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
          {teamWorkLabel('olderRatings')}
        </Button>
      )}
      <details>
        <summary>{teamWorkLabel('summary')}</summary>
        <p className="py-1 text-xs text-muted-foreground">{teamWorkLabel('summaryHelp')}</p>
        {data.summary.length === 0 ? (
          <p className="py-2 text-sm text-muted-foreground">{teamWorkLabel('noRatings')}</p>
        ) : (
          <ul className="py-2">
            {data.summary.map((r) => (
              <li className="break-words" key={[r.subject, r.dimension, r.grade, r.self].join('/')}>
                {actorLabel(r.subject, state)} · {dimensionName(r.dimension)} ·{' '}
                {r.self ? workLabel('self') : teamWorkLabel('peerRating')} · {workLabel(r.grade)} ×{' '}
                {r.count}
              </li>
            ))}
          </ul>
        )}
      </details>
      <Button size="xs" variant="ghost" onClick={() => void store.loadReviews()}>
        {teamWorkLabel('refreshRatings')}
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
      <summary>{teamWorkLabel(dispute ? 'disputeAction' : 'resolveAction')}</summary>
      <div className="space-y-2 py-2">
        {resolve && (
          <WorkChoice
            title={workLabel('grade')}
            value={grade ?? 'withdraw'}
            options={[
              ...gradeOptions(),
              { value: 'withdraw', label: teamWorkLabel('withdrawRating') }
            ]}
            change={(v) => {
              setGrade(grades.find((item) => item === v) ?? null)
            }}
          />
        )}
        <WorkTextField title={teamWorkLabel('reviewReason')} value={reason} set={setReason} />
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
          {teamWorkLabel(dispute ? 'submitDispute' : 'submitResolution')}
        </Button>
      </div>
    </details>
  )
}
