import { useId, useState } from 'react'
import {
  SubjectSchema,
  MemberEmailSchema,
  type Subject,
  type MemberTarget,
  type OperationOutput
} from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { WorkChoice } from './PlanWorkFields'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { teamWorkLabel } from './team-work-labels'

export function MemberInput({
  disabled,
  submit
}: {
  disabled: boolean
  submit: (target: MemberTarget) => Promise<boolean>
}) {
  const id = useId()
  const [text, setText] = useState('')
  const [added, setAdded] = useState(false)
  const subject = SubjectSchema.safeParse(text.trim())
  const email = MemberEmailSchema.safeParse(text)
  const target = subject.success
    ? { subject: subject.data }
    : email.success
      ? { email: email.data }
      : null
  return (
    <form
      className="space-y-2"
      onSubmit={async (e) => {
        e.preventDefault()
        if (target && (await submit(target))) {
          setText('')
          setAdded(true)
        }
      }}
    >
      <div className="space-y-1">
        <Label htmlFor={id}>{teamWorkLabel('memberAddress')}</Label>
        <p className="text-xs text-muted-foreground">{teamWorkLabel('memberAddressHelp')}</p>
        <Input
          id={id}
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            setAdded(false)
          }}
          required
          maxLength={254}
          aria-invalid={!!text && !target}
        />
      </div>
      <Button size="sm" variant="outline" type="submit" disabled={disabled || !target}>
        {teamWorkLabel('addMember')}
      </Button>
      {added && <p role="status">{teamWorkLabel('memberAdded')}</p>}
    </form>
  )
}
export function actorLabel(actor: string, state: AssistantState) {
  const session = state.session.kind === 'ready' ? state.session.value : null
  const names =
    state.contributionReview.kind === 'ready'
      ? state.contributionReview.value.memberLabels
      : undefined
  return session?.kind === 'signed-in' && actor === session.subject
    ? `${session.email} (${teamWorkLabel('you')})`
    : (names?.[actor] ?? actor)
}
export function TeamMembership({
  state,
  store,
  data,
  planId
}: {
  state: AssistantState
  store: ProjectAssistantStore
  data: OperationOutput<'getContributionReview'>
  planId: NonNullable<AssistantState['planSelection']>['planId']
}) {
  const [proposedExecutor, setExecutor] = useState<Subject | null>(null)
  const [proposedReviewer, setReviewer] = useState<Subject | null>(null)
  const executor =
    proposedExecutor && data.members.includes(proposedExecutor) ? proposedExecutor : data.executor
  const reviewer =
    proposedReviewer && data.members.includes(proposedReviewer) ? proposedReviewer : data.reviewer
  const disabled = state.pending !== null || state.selectedProject?.status !== 'active'
  const session = state.session.kind === 'ready' ? state.session.value : null
  const owner = session?.kind === 'signed-in' && session.subject === data.owner
  const options = data.members.map((value) => ({ value, label: actorLabel(value, state) }))
  return (
    <details>
      <summary>{teamWorkLabel('members')}</summary>
      <div className="space-y-3 py-2">
        <p>
          {teamWorkLabel('executor')} · {actorLabel(data.executor, state)}
        </p>
        <p>
          {teamWorkLabel('reviewer')} · {actorLabel(data.reviewer, state)}
        </p>
        {owner && state.selectedProject?.status === 'active' && (
          <MemberInput
            disabled={disabled}
            submit={(target) =>
              store.mutatePlan(
                planId,
                'subject' in target
                  ? { kind: 'add-member', ...target }
                  : { kind: 'add-member-by-email', ...target }
              )
            }
          />
        )}
        <ul>
          {data.members.map((member) => (
            <li className="flex flex-wrap items-center gap-2" key={member}>
              <span className="break-all">
                {actorLabel(member, state)}
                {member === data.owner && ` · ${teamWorkLabel('owner')}`}
              </span>
              {owner && member !== data.owner && (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() =>
                    void store.mutatePlan(planId, { kind: 'revoke-member', subject: member })
                  }
                >
                  {teamWorkLabel('removeMember')}
                </Button>
              )}
            </li>
          ))}
        </ul>
        {owner && (
          <div className="flex flex-wrap items-end gap-2">
            <WorkChoice
              title={teamWorkLabel('executor')}
              value={executor}
              options={options}
              change={(v) => {
                const s = data.members.find((m) => m === v)
                if (s) {
                  setExecutor(s)
                }
              }}
            />
            <WorkChoice
              title={teamWorkLabel('reviewer')}
              value={reviewer}
              options={options}
              change={(v) => {
                const s = data.members.find((m) => m === v)
                if (s) {
                  setReviewer(s)
                }
              }}
            />
            <Button
              size="sm"
              disabled={disabled || (executor === data.executor && reviewer === data.reviewer)}
              onClick={async () => {
                if (await store.mutatePlan(planId, { kind: 'assign', executor, reviewer })) {
                  setExecutor(null)
                  setReviewer(null)
                }
              }}
            >
              {teamWorkLabel('assign')}
            </Button>
          </div>
        )}
      </div>
    </details>
  )
}
