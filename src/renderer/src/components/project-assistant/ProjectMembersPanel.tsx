import { useEffect, useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantResource } from './AssistantFeedback'
import { ProjectInvitationsPanel } from './ProjectInvitationsPanel'
import {
  canChangeMemberRole,
  canManageProjectMembers,
  canRemoveProjectMember,
  projectRoleLabel,
  resolveProjectRole
} from './project-member-roles'
import { teamWorkLabel } from './team-work-labels'

export function actorLabel(actor: string, state: AssistantState) {
  const session = state.session.kind === 'ready' ? state.session.value : null
  if (session?.kind === 'signed-in' && actor === session.subject) {
    return `${session.email} (${teamWorkLabel('you')})`
  }
  const reviewLabels =
    state.contributionReview.kind === 'ready'
      ? state.contributionReview.value.memberLabels
      : undefined
  const memberLabels =
    state.projectMembers.kind === 'ready' ? state.projectMembers.value.memberLabels : undefined
  const roomLabels =
    state.roomMembers.kind === 'ready' ? state.roomMembers.value.memberLabels : undefined
  return reviewLabels?.[actor] ?? memberLabels?.[actor] ?? roomLabels?.[actor] ?? actor
}

export function ProjectMembersPanel({
  state,
  store,
  readOnly,
  legacyFallback
}: {
  state: AssistantState
  store: ProjectAssistantStore
  readOnly: boolean
  legacyFallback?: ReactNode
}) {
  const t = useTranslate()
  const myRole = resolveProjectRole(state.selectedProject, state)
  const canManage = canManageProjectMembers(myRole)
  const busy = state.pending !== null

  const unsupported =
    state.projectMembers.kind === 'error' &&
    state.projectMembers.error.code === 'unsupported-capability'

  if (unsupported && legacyFallback) {
    return <>{legacyFallback}</>
  }

  return (
    <div className="space-y-4">
      <AssistantResource
        resource={state.projectMembers}
        retry={() => void store.loadProjectMembers()}
      >
        {(data) => {
          const effectiveRole = myRole ?? data.myRole
          return data.members.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t('projectAssistant.noMembers', 'No project members found.')}
            </p>
          ) : (
            <ul className="space-y-2">
              {data.members.map((member) => {
                const label = actorLabel(member.subject, state)
                const canEditRole = !readOnly && canChangeMemberRole(effectiveRole, member)
                const canRemove = !readOnly && canRemoveProjectMember(effectiveRole, member)
                return (
                  <li
                    key={member.subject}
                    className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2 text-xs"
                  >
                    <span className="min-w-0 flex-1 break-all font-medium">{label}</span>
                    <Badge
                      variant={
                        member.role === 'owner'
                          ? 'secondary'
                          : member.role === 'maintainer'
                            ? 'outline'
                            : 'compactMuted'
                      }
                    >
                      {projectRoleLabel(t, member.role)}
                    </Badge>
                    {member.status === 'revoked' && (
                      <Badge variant="warning">
                        {t('projectAssistant.memberRevoked', 'Revoked')}
                      </Badge>
                    )}
                    {canEditRole && (
                      <Select
                        disabled={busy}
                        value={member.role}
                        onValueChange={(next) => {
                          if (
                            (next === 'maintainer' || next === 'member') &&
                            next !== member.role
                          ) {
                            void store.updateProjectMemberRole(member.subject, next)
                          }
                        }}
                      >
                        <SelectTrigger
                          size="sm"
                          aria-label={t('projectAssistant.memberRoleFor', 'Role for {{member}}', {
                            member: label
                          })}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="maintainer">
                            {projectRoleLabel(t, 'maintainer')}
                          </SelectItem>
                          <SelectItem value="member">{projectRoleLabel(t, 'member')}</SelectItem>
                        </SelectContent>
                      </Select>
                    )}
                    {canRemove && (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={busy}
                        aria-label={t('projectAssistant.removeMemberAria', 'Remove {{member}}', {
                          member: label
                        })}
                        onClick={() => void store.removeProjectMember(member.subject)}
                      >
                        {t('projectAssistant.removeMemberAction', 'Remove')}
                      </Button>
                    )}
                  </li>
                )
              })}
            </ul>
          )
        }}
      </AssistantResource>
      {canManage && (
        <ProjectInvitationsPanel
          key={state.projectId}
          state={state}
          store={store}
          readOnly={readOnly}
        />
      )}
    </div>
  )
}

export function WorkspaceMembershipSection({
  state,
  store,
  readOnly
}: {
  state: AssistantState
  store: ProjectAssistantStore
  readOnly: boolean
}) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const myRole = resolveProjectRole(state.selectedProject, state)
  const canManage = canManageProjectMembers(myRole)
  const projectId = state.projectId

  useEffect(() => {
    if (!open || !projectId) {
      return
    }
    void store.loadProjectMembers()
    if (canManage) {
      void store.loadProjectInvitations()
    }
  }, [open, projectId, canManage, store])

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger variant="row">
        <span className="inline-flex items-center gap-1">
          <ChevronRight className="size-4 group-data-[state=open]:rotate-90" />
          {t('projectAssistant.workspaceMembers', 'Workspace members & invitations')}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="py-2">
          <ProjectMembersPanel state={state} store={store} readOnly={readOnly} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}
