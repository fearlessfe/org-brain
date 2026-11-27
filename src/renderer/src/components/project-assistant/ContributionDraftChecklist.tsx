import { useState } from 'react'
import type { ContributionDraft } from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { WorkChoice } from './PlanWorkFields'
import { WorkEvidence } from './WorkEvidence'
import { actorLabel } from './TeamMembership'
import { planWorkLabel } from './plan-work-labels'
import { teamWorkLabel } from './team-work-labels'
import {
  dimensionName,
  grades,
  gradeOptions,
  type ContributionProps
} from './ContributionRatingForm'

export function ContributionDraftChecklist({
  drafts,
  version,
  state,
  store
}: ContributionProps & { drafts: ContributionDraft[] }) {
  const [checked, setChecked] = useState<Record<string, boolean>>({})
  const [adjustments, setAdjustments] = useState<Record<string, ContributionDraft['grade']>>({})
  const [open, setOpen] = useState<string | null>(null)
  const selections = drafts
    .filter((d) => d.version === version.version && checked[d.id])
    .map((d) => ({
      id: d.id,
      grade: adjustments[d.id] ?? d.grade
    }))
  const pending = state.pending !== null
  return (
    <fieldset className="space-y-3" disabled={pending}>
      <legend className="font-medium">{teamWorkLabel('draftRatings')}</legend>
      {drafts
        .filter((d) => d.version === version.version)
        .map((draft) => (
          <div key={draft.id} className="space-y-2 border-l border-border pl-3">
            <Label>
              <Checkbox
                checked={!!checked[draft.id]}
                onCheckedChange={(value) =>
                  setChecked((previous) => ({ ...previous, [draft.id]: value === true }))
                }
              />
              {actorLabel(draft.subject, state)} · {dimensionName(draft.dimension)}
            </Label>
            <blockquote className="whitespace-pre-wrap break-words">{draft.quote}</blockquote>
            {draft.source.kind === 'message' ? (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => {
                  if (draft.source.kind === 'message') {
                    void store.showSource(draft.source)
                  }
                }}
              >
                {teamWorkLabel('openEvidence')}
              </Button>
            ) : (
              <WorkEvidence
                planId={version.planId}
                revision={draft.source.revision}
                state={state}
                store={store}
                open={open === draft.id}
                toggle={() => setOpen(open === draft.id ? null : draft.id)}
              />
            )}
            <WorkChoice
              title={planWorkLabel('grade')}
              value={adjustments[draft.id] ?? draft.grade}
              options={gradeOptions()}
              change={(value) => {
                const grade = grades.find((g) => g === value)
                if (grade) {
                  setAdjustments((previous) => ({ ...previous, [draft.id]: grade }))
                }
              }}
            />
          </div>
        ))}
      <Button
        size="sm"
        disabled={pending || !selections.length}
        onClick={() =>
          void store.mutatePlan(version.planId, { kind: 'confirm-drafts', selections })
        }
      >
        {teamWorkLabel('confirmDrafts')} ({selections.length})
      </Button>
    </fieldset>
  )
}
