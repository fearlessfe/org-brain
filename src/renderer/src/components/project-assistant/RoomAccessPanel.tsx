import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { ProjectMemberRole } from '@orca-cloud/project-assistant-contract'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useTranslate } from '@/i18n/use-translate'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantResource } from './AssistantFeedback'
import { MemberInput, actorLabel } from './TeamMembership'
import {
  canRevokeRoomMemberAccess,
  projectRoleLabel,
  resolveProjectRole,
  resolveSubjectProjectRole
} from './project-member-roles'
import { teamWorkLabel } from './team-work-labels'

export function RoomAccessPanel({
  state,
  store,
  readOnly,
  viewerRole
}: {
  state: AssistantState
  store: ProjectAssistantStore
  readOnly: boolean
  viewerRole?: ProjectMemberRole | null
}) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const conversationId = state.conversationId
  const projectId = state.projectId
  const busy = state.pending !== null
  const currentSubject =
    state.session.kind === 'ready' && state.session.value.kind === 'signed-in'
      ? state.session.value.subject
      : null
  const effectiveViewerRole = viewerRole ?? resolveProjectRole(state.selectedProject, state)

  useEffect(() => {
    if (open && conversationId) {
      void store.loadRoomMembers(conversationId)
      if (projectId) {
        void store.loadProjectMembers()
      }
    }
  }, [open, conversationId, projectId, store])

  if (!conversationId) {
    return null
  }

  const unsupported =
    state.roomMembers.kind === 'error' && state.roomMembers.error.code === 'unsupported-capability'

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger variant="row">
        <span className="inline-flex items-center gap-1">
          <ChevronRight className="size-4 group-data-[state=open]:rotate-90" />
          {teamWorkLabel('roomMembers')}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="space-y-3 py-2">
          {!readOnly && <MemberInput disabled={busy} submit={store.shareRoom} />}
          {!unsupported && (
            <div className="space-y-2 border-t border-border pt-2">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {t('projectAssistant.roomMembersList', 'Room access')}
              </h4>
              <AssistantResource
                resource={state.roomMembers}
                retry={() => void store.loadRoomMembers(conversationId)}
              >
                {(data) =>
                  data.conversationId === conversationId &&
                  (data.members.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      {t('projectAssistant.noRoomMembers', 'No room members found.')}
                    </p>
                  ) : (
                    <ul className="space-y-1.5">
                      {data.members.map((subject) => {
                        const targetRole = resolveSubjectProjectRole(
                          subject,
                          state.selectedProject,
                          state
                        )
                        const canRevoke =
                          !readOnly &&
                          canRevokeRoomMemberAccess(
                            effectiveViewerRole,
                            targetRole,
                            subject === currentSubject
                          )
                        return (
                          <li key={subject} className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="min-w-0 flex-1 break-all">
                              {actorLabel(subject, state)}
                            </span>
                            {targetRole === 'owner' && (
                              <Badge variant="secondary">{projectRoleLabel(t, 'owner')}</Badge>
                            )}
                            {targetRole === 'maintainer' && (
                              <Badge variant="outline">{projectRoleLabel(t, 'maintainer')}</Badge>
                            )}
                            {canRevoke && (
                              <Button
                                type="button"
                                size="xs"
                                variant="ghost"
                                disabled={busy}
                                onClick={() => void store.revokeRoomAccess(subject, conversationId)}
                              >
                                {t('projectAssistant.revokeRoomAccess', 'Revoke room access')}
                              </Button>
                            )}
                          </li>
                        )
                      })}
                    </ul>
                  ))
                }
              </AssistantResource>
            </div>
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}
