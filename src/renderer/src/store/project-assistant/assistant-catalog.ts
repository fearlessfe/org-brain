import {
  isWorkspaceAgentConversation,
  type ConversationId,
  type ProjectId
} from '@orca-cloud/project-assistant-contract'
import type { AssistantRuntime } from './assistant-runtime'
import { createProjectSubscription } from './assistant-project-subscription'
import { createMessageReader } from './assistant-messages'
import { createAssistantTeamWork } from './assistant-team-work'
import { createAssistantPlanWork } from './assistant-plan-work'
import { createAssistantPlanVersions } from './assistant-plan-versions'
import { createAssistantRecentSelection } from './assistant-recent-selection'
import { readCatalogPage } from './assistant-catalog-page'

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
          list: async (cursor) => {
            const input = { limit: 50, cursor }
            const result = await bridge.listProjects({ ...input, includeCheckout: true })
            return result.kind === 'error' && result.error.code === 'invalid-input'
              ? bridge.listProjects(input)
              : result
          },
          complete: (items) => items.some((item) => item.id === preferred),
          valid: runtime.capture('session')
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
          complete: (items) =>
            (!preferred || items.some((item) => item.id === preferred)) &&
            items.some((item) => item.title === 'General' && !isWorkspaceAgentConversation(item)),
          valid: runtime.capture()
        }),
      (conversations) => {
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
      async () => {
        const result = await bridge.listProposals({
          projectId,
          limit: 50,
          cursor: page?.nextCursor ?? undefined
        })
        if (result.kind === 'ok' && page) {
          return {
            kind: 'ok',
            value: { ...result.value, items: merge(page.items, result.value.items) }
          }
        }
        return result
      },
      (proposals) => set({ proposals })
    )
  }
  const work = createAssistantPlanWork(runtime)
  const teamWork = createAssistantTeamWork(runtime, work.loadPlanWork)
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
      async () => {
        const result = await bridge.listPlans({
          projectId,
          limit: 50,
          cursor: page?.nextCursor ?? undefined
        })
        if (result.kind === 'ok' && page) {
          return {
            kind: 'ok',
            value: { ...result.value, items: merge(page.items, result.value.items) }
          }
        }
        return result
      },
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
  const refreshProject = async () => {
    await Promise.all([
      loadConversations(),
      loadContext(),
      loadProposals(),
      loadPlans(),
      loadMemoryStatus()
    ])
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
    loadReviews: teamWork.loadReviews
  })
  const selectProject = async (projectId: ProjectId) => {
    recent.record(projectId)
    runtime.invalidate('project')
    runtime.close('turn')
    runtime.close('project')
    const projects = get().projects
    const selectedProject =
      projects.kind === 'ready'
        ? (projects.value.items.find((item) => item.id === projectId) ?? null)
        : null
    set({
      projectId,
      selectedProject,
      conversationId: null,
      activeTab: 'chat',
      conversations: { kind: 'idle' },
      messages: { kind: 'idle' },
      messageHistory: 'latest',
      context: { kind: 'idle' },
      memoryStatus: { kind: 'idle' },
      contextHistory: { kind: 'idle' },
      proposals: { kind: 'idle' },
      plans: { kind: 'idle' },
      planVersions: { kind: 'idle' },
      planWork: { kind: 'idle' },
      contributionReview: { kind: 'idle' },
      workEvidence: { kind: 'idle' },
      reviewMessages: { kind: 'idle' },
      contributionHistory: { kind: 'idle' },
      executionHosts: { kind: 'idle' },
      planExecution: { kind: 'idle' },
      planVersion: { kind: 'idle' },
      planSelection: null,
      openInspection: null,
      inspectionDrafts: {},
      source: { kind: 'idle' },
      snapshot: { kind: 'idle' },
      turn: null,
      pending: null,
      actionError: null,
      subscriptionError: null
    })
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
      openInspection: null,
      messages: { kind: 'idle' },
      messageHistory: 'latest',
      turn: null,
      pending: null,
      actionError: null
    })
    await loadMessages()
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
    ...work,
    ...teamWork,
    loadPlanVersion,
    refreshProject,
    watchProject,
    selectProject,
    selectConversation
  }
}
function merge<T extends { id: string }>(previous: T[], incoming: T[]): T[] {
  const entries = new Map(previous.map((item) => [item.id, item]))
  incoming.forEach((item) => entries.set(item.id, item))
  return [...entries.values()]
}
export type AssistantCatalog = ReturnType<typeof createAssistantCatalog>
