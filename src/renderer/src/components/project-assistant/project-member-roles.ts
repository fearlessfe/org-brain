import type {
  Member,
  Project,
  ProjectInvitation,
  ProjectInvitationRole,
  ProjectMemberRole
} from '@orca-cloud/project-assistant-contract'
import type { Translate } from '@/i18n/use-translate'
import type { AssistantState } from '@/store/project-assistant/assistant-state'

export function resolveProjectRole(
  project: Project | null,
  state: Pick<AssistantState, 'session' | 'projectMembers'>
): ProjectMemberRole | null {
  if (!project || state.session.kind !== 'ready' || state.session.value.kind !== 'signed-in') {
    return null
  }
  if (project.memberRole) {
    return project.memberRole
  }
  if (
    state.projectMembers.kind === 'ready' &&
    state.projectMembers.value.projectId === project.id
  ) {
    return state.projectMembers.value.myRole
  }
  return project.owner === state.session.value.subject ? 'owner' : 'member'
}

export function canManageProjectMembers(role: ProjectMemberRole | null): boolean {
  return role === 'owner' || role === 'maintainer'
}

export function projectRoleLabel(t: Translate, role: ProjectMemberRole): string {
  switch (role) {
    case 'owner':
      return t('projectAssistant.roleOwner', 'Owner')
    case 'maintainer':
      return t('projectAssistant.roleMaintainer', 'Maintainer')
    case 'member':
      return t('projectAssistant.roleMember', 'Member')
  }
}

// Mirrors cloud project-members.ts: only owners change roles; owners are never demoted or removed.
export function canChangeMemberRole(myRole: ProjectMemberRole | null, member: Member): boolean {
  return member.status === 'active' && myRole === 'owner' && member.role !== 'owner'
}

export function canRemoveProjectMember(myRole: ProjectMemberRole | null, member: Member): boolean {
  if (member.status !== 'active' || member.role === 'owner') {
    return false
  }
  return myRole === 'owner' || (myRole === 'maintainer' && member.role === 'member')
}

export function invitableProjectRoles(
  viewerRole: ProjectMemberRole | null
): readonly ProjectInvitationRole[] {
  return viewerRole === 'owner' ? ['member', 'maintainer'] : ['member']
}

export function resolveSubjectProjectRole(
  subject: string,
  project: Project | null,
  state: Pick<AssistantState, 'projectMembers'>
): ProjectMemberRole | null {
  if (project?.owner === subject) {
    return 'owner'
  }
  if (
    state.projectMembers.kind === 'ready' &&
    (!project || state.projectMembers.value.projectId === project.id)
  ) {
    if (state.projectMembers.value.owner === subject) {
      return 'owner'
    }
    return state.projectMembers.value.members.find((m) => m.subject === subject)?.role ?? null
  }
  return null
}

export function canRevokeRoomMemberAccess(
  viewerRole: ProjectMemberRole | null,
  targetRole: ProjectMemberRole | null,
  isSelf: boolean
): boolean {
  if (isSelf || targetRole === 'owner') {
    return false
  }
  if (viewerRole === 'owner') {
    return targetRole === 'maintainer' || targetRole === 'member' || targetRole === null
  }
  if (viewerRole === 'maintainer') {
    return targetRole === 'member'
  }
  return false
}

export function invitationStatus(
  invitation: ProjectInvitation,
  nowMs = Date.now()
): 'active' | 'revoked' | 'expired' | 'exhausted' {
  if (invitation.revokedAt) {
    return 'revoked'
  }
  if (Date.parse(invitation.expiresAt) <= nowMs) {
    return 'expired'
  }
  if (invitation.usedCount >= invitation.maxUses) {
    return 'exhausted'
  }
  return 'active'
}
