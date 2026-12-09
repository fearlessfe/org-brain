import { createNonSecureContextUuid as createBrowserUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import type {
  ConversationId,
  InvitationId,
  OperationInput,
  OperationOutput,
  ProjectId,
  ProjectInvitationRole,
  Subject
} from '@orca-cloud/project-assistant-contract'
import type { AssistantRuntime } from './assistant-runtime'

export type CreateInvitationOptions = Omit<
  OperationInput<'createProjectInvitation'>,
  'projectId' | 'requestId'
>

export function createAssistantMembers(
  runtime: AssistantRuntime,
  callbacks: {
    loadProjects: () => Promise<void>
    selectProject: (projectId: ProjectId) => Promise<void>
    loadReviews: () => Promise<void>
  }
) {
  const { bridge, get, set, read, mutate } = runtime

  async function loadProjectMembers(includeRevoked = false) {
    const { projectId } = get()
    if (!projectId) {
      return
    }
    await read(
      'projectMembers',
      () =>
        bridge.listProjectMembers({
          projectId,
          ...(includeRevoked ? { includeRevoked: true } : {})
        }),
      (projectMembers) => set({ projectMembers })
    )
  }

  async function loadProjectInvitations(includeInactive = true) {
    const { projectId } = get()
    if (!projectId) {
      return
    }
    await read(
      'projectInvitations',
      () =>
        bridge.listProjectInvitations({
          projectId,
          ...(includeInactive ? { includeInactive: true } : {})
        }),
      (projectInvitations) => set({ projectInvitations })
    )
  }

  async function loadRoomMembers(conversationId?: ConversationId) {
    const { projectId, conversationId: activeConversationId } = get()
    const targetRoomId = conversationId ?? activeConversationId
    if (!projectId || !targetRoomId) {
      return
    }
    await read(
      'roomMembers',
      () => bridge.listProjectRoomMembers({ projectId, conversationId: targetRoomId }),
      (roomMembers) => set({ roomMembers })
    )
  }

  async function updateProjectMemberRole(subject: Subject, role: ProjectInvitationRole) {
    const { projectId } = get()
    if (!projectId) {
      return false
    }
    const ok = await mutate(
      'update-member-role',
      () =>
        bridge.updateProjectMemberRole({
          projectId,
          subject,
          role,
          requestId: createBrowserUuid()
        }),
      () => {}
    )
    if (ok && get().projectId === projectId) {
      await Promise.all([loadProjectMembers(), callbacks.loadProjects()])
    }
    return ok
  }

  async function removeProjectMember(subject: Subject) {
    const { projectId } = get()
    if (!projectId) {
      return false
    }
    const ok = await mutate(
      'remove-member',
      () =>
        bridge.removeProjectMember({
          projectId,
          subject,
          requestId: createBrowserUuid()
        }),
      () => {}
    )
    if (ok && get().projectId === projectId) {
      await loadProjectMembers()
      if (get().roomMembers.kind === 'ready') {
        void loadRoomMembers()
      }
      if (get().contributionReview.kind === 'ready') {
        void callbacks.loadReviews()
      }
    }
    return ok
  }

  async function createProjectInvitation(
    input: CreateInvitationOptions
  ): Promise<OperationOutput<'createProjectInvitation'> | null> {
    const { projectId } = get()
    if (!projectId) {
      return null
    }
    let created: OperationOutput<'createProjectInvitation'> | null = null
    const ok = await mutate(
      'create-invitation',
      () =>
        bridge.createProjectInvitation({
          projectId,
          requestId: createBrowserUuid(),
          ...input
        }),
      (value) => {
        created = value
      }
    )
    if (ok && get().projectId === projectId) {
      await loadProjectInvitations()
    }
    return ok ? created : null
  }

  async function revokeProjectInvitation(invitationId: InvitationId) {
    const { projectId } = get()
    if (!projectId) {
      return false
    }
    const ok = await mutate(
      'revoke-invitation',
      () =>
        bridge.revokeProjectInvitation({
          projectId,
          invitationId,
          requestId: createBrowserUuid()
        }),
      () => {}
    )
    if (ok && get().projectId === projectId) {
      await loadProjectInvitations()
    }
    return ok
  }

  async function acceptProjectInvitation(
    token: string
  ): Promise<OperationOutput<'acceptProjectInvitation'> | null> {
    let accepted: OperationOutput<'acceptProjectInvitation'> | null = null
    const ok = await mutate(
      'accept-invitation',
      () =>
        bridge.acceptProjectInvitation({
          token: token.trim(),
          requestId: createBrowserUuid()
        }),
      (value) => {
        accepted = value
        const existing = get().projects
        const merged =
          existing.kind === 'ready'
            ? [
                value.project,
                ...existing.value.items.filter((item) => item.id !== value.project.id)
              ]
            : [value.project]
        set({
          projects: {
            kind: 'ready',
            value: {
              items: merged,
              nextCursor: existing.kind === 'ready' ? existing.value.nextCursor : null
            }
          }
        })
        void callbacks.selectProject(value.project.id)
        void callbacks.loadProjects()
      },
      'session'
    )
    return ok ? accepted : null
  }

  async function revokeRoomAccess(subject: Subject, conversationId?: ConversationId) {
    const { projectId, conversationId: activeConversationId } = get()
    const targetRoomId = conversationId ?? activeConversationId
    if (!projectId || !targetRoomId) {
      return false
    }
    const ok = await mutate(
      'revoke-room-access',
      () =>
        bridge.revokeProjectRoomAccess({
          projectId,
          conversationId: targetRoomId,
          subject,
          requestId: createBrowserUuid()
        }),
      () => {}
    )
    if (ok && get().projectId === projectId && get().conversationId === targetRoomId) {
      await loadRoomMembers(targetRoomId)
      if (get().contributionReview.kind === 'ready') {
        void callbacks.loadReviews()
      }
    }
    return ok
  }

  return {
    loadProjectMembers,
    loadProjectInvitations,
    loadRoomMembers,
    updateProjectMemberRole,
    removeProjectMember,
    createProjectInvitation,
    revokeProjectInvitation,
    acceptProjectInvitation,
    revokeRoomAccess,
    loadProjectMembersIfReady: () =>
      get().projectMembers.kind === 'ready' ? loadProjectMembers() : Promise.resolve(),
    loadProjectInvitationsIfReady: () =>
      get().projectInvitations.kind === 'ready' ? loadProjectInvitations() : Promise.resolve(),
    loadRoomMembersIfReady: () =>
      get().roomMembers.kind === 'ready' ? loadRoomMembers() : Promise.resolve()
  }
}
