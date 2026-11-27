import { useTranslate } from '@/i18n/use-translate'
import { useState } from 'react'
import type {
  OperationOutput,
  PlanVersion,
  WorkAction
} from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantError, AssistantResource } from './AssistantFeedback'
import { DeliveryWorktreeReview } from './DeliveryWorktreeReview'
import { DeliverableText } from './PlanDeliverable'
import { WorkTextField } from './PlanWorkFields'
import { planWorkLabel } from './plan-work-labels'

type WorkEvent = OperationOutput<'getPlanWork'>['events'][number]

export function DeliveryInspectionDialog({
  version,
  criteria,
  events,
  submission,
  state,
  store,
  act,
  disabled
}: {
  version: PlanVersion
  criteria: string[]
  events: WorkEvent[]
  submission: number
  state: AssistantState
  store: ProjectAssistantStore
  act: (action: WorkAction) => Promise<boolean>
  disabled: boolean
}) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [tried, setTried] = useState(false)
  const [checks, setChecks] = useState(() =>
    criteria.map((criterion) => ({ criterion, passed: false, note: '' }))
  )
  const review = t('projectAssistant.reviewDelivery', 'Review delivery')
  const event =
    events.find((item) => item.revision === submission) ??
    (state.workEvidence.kind === 'ready' &&
    state.workEvidence.value.planId === version.planId &&
    state.workEvidence.value.revision === submission
      ? state.workEvidence.value.event
      : null)
  const delivery = event?.action.kind === 'submit' ? event.action : null
  const loadDelivery = () => store.loadWorkEvidence(version.planId, submission)
  const busy = state.pending === 'update-plan-work'
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) {
          return
        }
        setOpen(next)
        if (next) {
          setTried(false)
          store.clearError()
          setChecks((current) =>
            current.length === criteria.length &&
            current.every((item, index) => item.criterion === criteria[index])
              ? current
              : criteria.map((criterion) => ({ criterion, passed: false, note: '' }))
          )
          if (!delivery) {
            void loadDelivery()
          }
        }
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" disabled={disabled}>
          {review}
        </Button>
      </DialogTrigger>
      <DialogContent size="review" surface="security" scrollable phoneSheet busy={busy}>
        <DialogHeader>
          <DialogTitle>{review}</DialogTitle>
          <DialogDescription>
            {t(
              'projectAssistant.deliveryRevision',
              'Plan v{{version}} · Submission #{{submission}}',
              {
                version: version.version,
                submission
              }
            )}
          </DialogDescription>
        </DialogHeader>
        {delivery ? (
          <dl className="space-y-2 rounded-md border border-border p-3 text-sm">
            {event?.gitDelivery && (
              <DeliveryWorktreeReview delivery={event.gitDelivery} disabled={disabled} />
            )}
            <dt className="font-medium">{planWorkLabel('artifact')}</dt>
            <dd className="whitespace-pre-wrap break-words">
              <DeliverableText text={delivery.artifact} />
            </dd>
            <dt className="font-medium">{planWorkLabel('evidence')}</dt>
            <dd className="whitespace-pre-wrap break-words">
              <DeliverableText text={delivery.evidence} />
            </dd>
          </dl>
        ) : (
          <AssistantResource resource={state.workEvidence} retry={() => void loadDelivery()}>
            {() => (
              <p role="status">
                {t(
                  'projectAssistant.deliveryUnavailable',
                  'This submission is unavailable for review.'
                )}
              </p>
            )}
          </AssistantResource>
        )}
        <form
          className="space-y-4"
          onSubmit={async (event) => {
            event.preventDefault()
            if (disabled || !delivery || checks.some((check) => !check.note.trim())) {
              return
            }
            setTried(true)
            if (await act({ kind: 'inspect', submission, checks })) {
              setOpen(false)
            }
          }}
        >
          {checks.map((check, index) => (
            <fieldset
              key={check.criterion}
              className="min-w-0 space-y-2"
              disabled={disabled || !delivery}
            >
              <legend className="break-words text-sm font-medium">
                {index + 1}. {check.criterion}
              </legend>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={check.passed}
                  onCheckedChange={(passed) =>
                    setChecks((list) =>
                      list.map((item, i) =>
                        i === index ? { ...item, passed: passed === true } : item
                      )
                    )
                  }
                />
                {planWorkLabel('pass')}
              </label>
              <WorkTextField
                title={planWorkLabel('result')}
                value={check.note}
                set={(note) =>
                  setChecks((list) =>
                    list.map((item, i) => (i === index ? { ...item, note } : item))
                  )
                }
              />
            </fieldset>
          ))}
          {tried && state.actionError && <AssistantError error={state.actionError} />}
          <DialogFooter>
            <DialogCancel variant="ghost" />
            <Button
              type="submit"
              size="sm"
              disabled={disabled || !delivery || checks.some((c) => !c.note.trim())}
            >
              {checks.every((check) => check.passed)
                ? t('projectAssistant.acceptDelivery', 'Accept delivery')
                : t('projectAssistant.requestRework', 'Request rework')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
