// @protected-copy scope=file
import { useEffect, useRef, useState } from 'react'
import type { GitDelivery } from '@orca-cloud/project-assistant-contract'
import { openDeliveryPullRequest } from './open-delivery-pull-request'
import {
  parseChangeRequestUrl,
  type NativeChatOpenedPullRequest
} from '../../../../shared/native-chat/tools/native-chat-opened-pull-requests'
import { FileDiff, GitPullRequest, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { DeliverableText } from './PlanDeliverable'
import { openDeliveryWorktreeDiff } from './open-delivery-worktree-diff'

type ReviewKind = 'diff' | 'review'
type ReviewOutcome = 'opened' | 'missing' | 'changed' | 'unavailable'

async function runDeliveryReviewOpen(
  kind: ReviewKind,
  delivery: GitDelivery,
  link: NativeChatOpenedPullRequest | null,
  signal: AbortSignal
): Promise<ReviewOutcome> {
  try {
    const result = await (kind === 'review' && link
      ? openDeliveryPullRequest(delivery, link, signal)
      : openDeliveryWorktreeDiff(delivery, signal))
    return result === 'opened' || result === 'missing' || result === 'changed'
      ? result
      : 'unavailable'
  } catch {
    return 'unavailable'
  }
}

function deliveryReviewErrorMessage(
  t: Translate,
  kind: ReviewKind,
  reason: Exclude<ReviewOutcome, 'opened'>
): string {
  if (reason === 'missing') {
    return t(
      'projectAssistant.deliveryWorktreeMissing',
      'Connect the execution host and open the repository in Orca, then try again.'
    )
  }
  if (reason === 'changed') {
    return t(
      'projectAssistant.deliveryHeadChanged',
      'The worktree branch or HEAD has changed since delivery. Use the recorded commits to review this submission.'
    )
  }
  return kind === 'review'
    ? t(
        'projectAssistant.deliveryReviewUnavailable',
        'Orca could not load this review. Open its link to continue.'
      )
    : t(
        'projectAssistant.deliveryDiffUnavailable',
        'Orca could not read the complete worktree diff.'
      )
}

export function DeliveryWorktreeReview({
  delivery,
  disabled
}: {
  delivery: GitDelivery
  disabled: boolean
}) {
  const t = useTranslate()
  const pending = useRef<AbortController | null>(null)
  const link = delivery.reviewUrl ? parseChangeRequestUrl(delivery.reviewUrl) : null
  const [opening, setOpening] = useState<ReviewKind | null>(null)
  const [failure, setFailure] = useState<{
    kind: ReviewKind
    reason: Exclude<ReviewOutcome, 'opened'>
  } | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  async function open(kind: ReviewKind) {
    if (pending.current) {
      return
    }
    const request = new AbortController()
    pending.current = request
    setOpening(kind)
    setFailure(null)
    const result = await runDeliveryReviewOpen(kind, delivery, link, request.signal)
    if (pending.current === request) {
      pending.current = null
    }
    if (request.signal.aborted) {
      return
    }
    setOpening(null)
    if (result !== 'opened') {
      setFailure({ kind, reason: result })
    }
  }
  return (
    <>
      <dt className="font-medium">{t('projectAssistant.deliveryWorktree', 'Delivery worktree')}</dt>
      <dd className="min-w-0 space-y-1">
        <p className="break-all font-mono text-xs">
          {delivery.branch ?? t('projectAssistant.detachedHead', 'Detached HEAD')}
        </p>
        <details className="text-xs">
          <summary className="cursor-pointer font-mono">
            {delivery.baseSha.slice(0, 12)} → {delivery.headSha.slice(0, 12)}
          </summary>
          <div className="mt-1 space-y-1 break-all font-mono text-muted-foreground">
            <p>{delivery.worktreePath}</p>
            <p>{delivery.baseSha}</p>
            <p>{delivery.headSha}</p>
          </div>
        </details>
        {delivery.snapshotSha === null && (
          <p role="status" className="text-xs text-muted-foreground">
            {t(
              'projectAssistant.deliverySnapshotUnavailable',
              'The execution host could not save a snapshot for this delivery.'
            )}
          </p>
        )}
        {delivery.hasUncommittedChanges && delivery.snapshotSha === undefined && (
          <p className="text-xs text-muted-foreground">
            {t(
              'projectAssistant.deliveryUncommitted',
              'This delivery included uncommitted changes. The diff shows their current contents.'
            )}
          </p>
        )}
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled || opening !== null || delivery.snapshotSha === null}
          onClick={() => void open('diff')}
        >
          {opening === 'diff' ? <Loader2 className="size-4 animate-spin" /> : <FileDiff />}
          {opening === 'diff'
            ? t('projectAssistant.openingDeliveryDiff', 'Opening diff…')
            : delivery.snapshotSha
              ? t('projectAssistant.openDeliverySnapshot', 'Open delivery snapshot')
              : t('projectAssistant.openDeliveryDiff', 'Open worktree diff')}
        </Button>
        {failure?.kind === 'diff' && (
          <p role="alert" className="text-xs text-destructive">
            {deliveryReviewErrorMessage(t, 'diff', failure.reason)}
          </p>
        )}
      </dd>
      {delivery.reviewUrl && (
        <>
          <dt className="font-medium">
            {t('projectAssistant.deliveryHostedReview', 'Pull or merge request')}
          </dt>
          <dd className="space-y-1 break-all">
            {link && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={disabled || opening !== null}
                onClick={() => void open('review')}
              >
                {opening === 'review' ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <GitPullRequest />
                )}
                {opening === 'review'
                  ? t('projectAssistant.openingDeliveryReview', 'Opening review…')
                  : t('projectAssistant.openDeliveryReview', 'Review in Orca')}
              </Button>
            )}
            {failure?.kind === 'review' && (
              <p role="alert" className="text-xs text-destructive">
                {deliveryReviewErrorMessage(t, 'review', failure.reason)}
              </p>
            )}
            <p>
              <DeliverableText text={delivery.reviewUrl} />
            </p>
          </dd>
        </>
      )}
    </>
  )
}
