import {
  isWorkspaceAgentConversation,
  type ConversationId,
  type Project,
  type ProjectId
} from '@orca-cloud/project-assistant-contract'
import { createWorkspaceNavigation } from './workspace-navigation'
import { createAssistantDeliverables } from './assistant-deliverables'
import type { AssistantRuntime } from './assistant-runtime'
import { projectScopedInitialState } from './assistant-state'
import { createProjectSubscription } from './assistant-project-subscription'
import { createMessageReader } from './assistant-messages'
import { createAssistantMembers } from './assistant-members'
import { createAssistantTeamWork } from './assistant-team-work'
import { createAssistantPlanWork } from './assistant-plan-work'
import { createAssistantPlanVersions } from './assistant-plan-versions'
import { createAssistantRecentSelection } from './assistant-recent-selection'
import { createAssistantLocalDispatches } from './assistant-local-dispatches'
import { listWorkspaceProjectsWithRole, readCatalogPage } from './assistant-catalog-page'

export function createAssistantCatalog(runtime: AssistantRuntime, onMessagesLoaded: () => void) {
  const { bridge, get, set, read } = runtime
  const recent = createAssistantRecentSelection(runtime)
  const loadProjects = (more = false) => {
    const { projects: previous, projectId } = get()
    const page = more && previous.kind === 'ready' ? previous.value : null
    const preferred = projectId ?? recent.read()
    return read(
      'projects',
      () =>
        readCatalogPage({
          page,
          list: (cursor) =>
            listWorkspaceProjectsWithRole(bridge, {
              limit: 50,
              cursor,
              includeCheckout: true,
              includeChangeSequence: true
            }),
          seek: {
            complete: (items) => items.some((item) => item.id === preferred),
            valid: runtime.capture('session')
          }
        }),
      (projects) => {
        set({ projects })
        if (projects.kind !== 'ready') {
          return
        }
        const items = projects.value.items
        const currentId = get().projectId
        const selected = items.find((item) => item.id === currentId)
        if (selected) {
          set({ selectedProject: selected })
        } else if (!currentId) {
          const initial =
            items.find((item) => item.id === preferred) ??
            items.reduce<(typeof items)[number] | undefined>(
              (latest, item) =>
                !latest || Date.parse(item.updatedAt) > Date.parse(latest.updatedAt)
                  ? item
                  : latest,
              undefined
            )
          if (initial) {
            void selectProject(initial.id)
          }
        }
      },
      'session'
    )
  }
  const loadConversations = (more = false) => {
    const { projectId, conversationId, conversations: previous } = get()
    if (!projectId) {
      return Promise.resolve()
    }
    const page = more && previous.kind === 'ready' ? previous.value : null
    const preferred = conversationId ?? recent.read(projectId)
    return read(
      'conversations',
      () =>
        readCatalogPage({
          page,
          list: (cursor) => bridge.listConversations({ projectId, limit: 50, cursor }),
          seek: {
            complete: (items) =>
              (!preferred || items.some((item) => item.id === preferred)) &&
              items.some((item) => item.title === 'General' && !isWorkspaceAgentConversation(item)),
            valid: runtime.capture()
          }
        }),
      (conversations) => {
        runtime.reconcileRoomAccess(conversations)
        set({ conversations })
        if (conversations.kind === 'ready' && !get().conversationId) {
          const items = conversations.value.items
          const rooms = items.filter((item) => !isWorkspaceAgentConversation(item))
          const initial =
            rooms.find((item) => item.id === preferred) ??
            rooms.find((item) => item.title === 'General') ??
            rooms[0] ??
            items[0]
          if (initial) {
            void selectConversation(initial.id)
          }
        }
      }
    )
  }
  const loadMessages = createMessageReader(runtime, onMessagesLoaded)
  const loadContext = () => {
    const projectId = get().projectId
    return projectId
      ? read(
          'context',
          () => bridge.getContext({ projectId }),
          (context) => set({ context })
        )
      : Promise.resolve()
  }
  const loadMemoryStatus = () => {
    const projectId = get().projectId
    if (!projectId) {
      return Promise.resolve()
    }
    set({ memoryStatus: { kind: 'loading' } })
    return read(
      'memoryStatus',
      () => bridge.getMemoryStatus({ projectId }),
      (memoryStatus) => set({ memoryStatus })
    )
  }
  const loadProposals = (more = false) => {
    const { projectId, proposals: previous } = get()
    if (!projectId) {
      return Promise.resolve()
    }
    const page = more && previous.kind === 'ready' ? previous.value : null
    return read(
      'proposals',
      () =>
        readCatalogPage({
          page,
          list: (cursor) => bridge.listProposals({ projectId, limit: 50, cursor })
        }),
      (proposals) => set({ proposals })
    )
  }
  const work = createAssistantPlanWork(runtime)
  const deliverables = createAssistantDeliverables(runtime)
  const teamWork = createAssistantTeamWork(runtime, work.loadPlanWork, () => {
    void members.loadRoomMembersIfReady()
  })
  const localDispatches = createAssistantLocalDispatches(runtime)
  const members = createAssistantMembers(runtime, {
    loadProjects: () => loadProjects(),
    selectProject: (id) => selectProject(id),
    loadReviews: () => teamWork.loadReviews()
  })
  const { loadPlanVersions, readPlanVersion, loadPlanVersion } =
    createAssistantPlanVersions(runtime)
  const loadPlans = (more = false) => {
    const { projectId, plans: previous } = get()
    if (!projectId) {
      return Promise.resolve()
    }
    const page = more && previous.kind === 'ready' ? previous.value : null
    return read(
      'plans',
      () =>
        readCatalogPage({
          page,
          list: (cursor) => bridge.listPlans({ projectId, limit: 50, cursor })
        }),
      (plans) => {
        set({ plans })
        const selection = get().planSelection
        if (plans.kind === 'ready' && selection) {
          void work.loadPlanWork()
          void teamWork.loadReviews()
          void teamWork.loadExecution()
          void loadPlanVersions(selection.planId)
          const latest = plans.value.items.find((plan) => plan.id === selection.planId)
          if (selection.version === 'latest' && latest) {
            void readPlanVersion(latest.id, latest.currentVersion)
          }
        }
      }
    )
  }
  const refreshEvidence = async () => {
    await Promise.all([loadContext(), loadProposals(), loadPlans(), loadMemoryStatus()])
  }
  const refreshProject = async () => {
    await Promise.all([loadConversations(), refreshEvidence(), teamWork.loadExecutionHosts()])
  }
  const watchProject = createProjectSubscription(runtime, {
    loadProjects,
    loadContext,
    loadProposals,
    loadPlans,
    loadConversations,
    loadMessages,
    loadMemoryStatus,
    loadExecutionHosts: teamWork.loadExecutionHosts,
    loadReviews: teamWork.loadReviews,
    loadProjectMembers: members.loadProjectMembersIfReady,
    loadProjectInvitations: members.loadProjectInvitationsIfReady,
    loadRoomMembers: members.loadRoomMembersIfReady,
    loadLocalDispatches: localDispatches.loadLocalDispatches
  })
  const resumeProject = async () => {
    if (!get().projectId) {
      return
    }
    await Promise.all([loadProjects(), refreshProject(), watchProject()])
  }
  const selectProject = async (projectId: ProjectId, resolved?: Project) => {
    recent.record(projectId)
    runtime.invalidate('project')
    runtime.close('turn')
    runtime.close('project')
    const projects = get().projects
    const listed =
      projects.kind === 'ready' && projects.value.items.find((item) => item.id === projectId)
    const selectedProject = resolved?.id === projectId ? resolved : listed || null
    set({
      projectId,
      selectedProject,
      ...projectScopedInitialState()
    })
    if (selectedProject && !listed) {
      void loadProjects()
    }
    if (!selectedProject) {
      const current = runtime.capture()
      await loadProjects()
      if (!current()) {
        return
      }
    }
    await Promise.all([refreshProject(), watchProject()])
  }
  const selectConversation = async (conversationId: ConversationId) => {
    const { projectId, conversations } = get()
    const selected =
      conversations.kind === 'ready'
        ? conversations.value.items.find((item) => item.id === conversationId)
        : undefined
    if (projectId && (!selected || !isWorkspaceAgentConversation(selected))) {
      recent.record(conversationId, projectId)
    }
    runtime.invalidate('conversation')
    runtime.close('turn')
    set({
      conversationId,
      activeTab: 'chat',
      workDispatch: null,
      openInspection: null,
      messages: { kind: 'idle' },
      localDispatches: { kind: 'idle' },
      roomMembers: { kind: 'idle' },
      messageHistory: 'latest',
      turn: null,
      pending: null,
      actionError: null
    })
    await Promise.all([loadMessages(), localDispatches.loadLocalDispatches()])
  }
  return {
    loadMemoryStatus,
    loadProjects,
    loadConversations,
    loadMessages,
    loadContext,
    loadProposals,
    loadPlans,
    loadPlanVersions,
    ...createWorkspaceNavigation(runtime),
    ...work,
    ...deliverables,
    ...teamWork,
    ...members,
    ...localDispatches,
    loadPlanVersion,
    refreshProject,
    refreshEvidence,
    resumeProject,
    watchProject,
    selectProject,
    selectConversation
  }
}
export type AssistantCatalog = ReturnType<typeof createAssistantCatalog>
