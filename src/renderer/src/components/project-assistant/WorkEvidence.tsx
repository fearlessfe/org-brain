import type { ContributionProps as Props } from './ContributionRatingForm'
import { AssistantResource } from './AssistantFeedback'
import { Button } from '@/components/ui/button'
import { teamWorkLabel } from './team-work-labels'
import { PlanWorkActivity } from './PlanWorkActivity'
export function WorkEvidence({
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
            void store.loadDeliverables(planId)
          }
        }}
      >
        {teamWorkLabel('activityReference')} #{revision}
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
                <PlanWorkActivity event={value.event} store={store} state={state} />
              </ol>
            )
          }
        </AssistantResource>
      )}
    </div>
  )
}
