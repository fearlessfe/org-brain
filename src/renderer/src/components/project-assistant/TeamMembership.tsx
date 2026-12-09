import { useEffect, useId, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import {
  SubjectSchema,
  MemberEmailSchema,
  type Subject,
  type MemberTarget,
  type OperationOutput
} from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { WorkChoice } from './PlanWorkFields'
import { actorLabel, ProjectMembersPanel } from './ProjectMembersPanel'
import { canManageProjectMembers, resolveProjectRole } from './project-member-roles'
import { teamWorkLabel } from './team-work-labels'

export { actorLabel }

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
  const [open, setOpen] = useState(false)
  const [proposedExecutor, setExecutor] = useState<Subject | null>(null)
  const [proposedReviewer, setReviewer] = useState<Subject | null>(null)
  const executor =
    proposedExecutor && data.members.includes(proposedExecutor) ? proposedExecutor : data.executor
  const reviewer =
    proposedReviewer && data.members.includes(proposedReviewer) ? proposedReviewer : data.reviewer
  const readOnly = state.selectedProject?.status !== 'active'
  const disabled = state.pending !== null || readOnly
  const session = state.session.kind === 'ready' ? state.session.value : null
  const owner = session?.kind === 'signed-in' && session.subject === data.owner
  const canManage = canManageProjectMembers(resolveProjectRole(state.selectedProject, state))
  const options = data.members.map((value) => ({ value, label: actorLabel(value, state) }))

  useEffect(() => {
    if (!open || !state.projectId) {
      return
    }
    void store.loadProjectMembers()
    if (canManage) {
      void store.loadProjectInvitations()
    }
  }, [open, state.projectId, canManage, store])

  const legacyFallback = (
    <div className="space-y-3">
      {owner && !readOnly && (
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
    </div>
  )

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger variant="row">
        <span className="inline-flex items-center gap-1">
          <ChevronRight className="size-4 group-data-[state=open]:rotate-90" />
          {teamWorkLabel('members')}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="space-y-3 py-2">
          <p>
            {teamWorkLabel('executor')} · {actorLabel(data.executor, state)}
          </p>
          <p>
            {teamWorkLabel('reviewer')} · {actorLabel(data.reviewer, state)}
          </p>
          <ProjectMembersPanel
            state={state}
            store={store}
            readOnly={readOnly}
            legacyFallback={legacyFallback}
          />
          {owner && (
            <div className="flex flex-wrap items-end gap-2 border-t border-border pt-3">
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
      </CollapsibleContent>
    </Collapsible>
  )
}
