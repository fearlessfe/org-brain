import {
  isWorkspaceAgentConversation,
  type ConversationId,
  type ProjectId
} from '@orca-cloud/project-assistant-contract'
import type { AssistantRuntime } from './assistant-runtime'
import { createProjectSubscription } from './assistant-project-subscription'
import { createMessageReader } from './assistant-messages'
import { createAssistantPlanVersions } from './assistant-plan-versions'

export function createAssistantCatalog(runtime: AssistantRuntime, onMessagesLoaded: () => void) {
  const { bridge, get, set, read } = runtime
  const loadProjects = (more = false) => {
    const previous = get().projects
    const page = more && previous.kind === 'ready' ? previous.value : null
    return read(
      'projects',
      async () => {
        const result = await bridge.listProjects({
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
      (projects) => {
        set({ projects })
        if (projects.kind === 'ready') {
          const selected = projects.value.items.find((item) => item.id === get().projectId)
          if (selected) {
            set({ selectedProject: selected })
          }
        }
      },
      'session'
    )
  }
  const loadConversations = (more = false) => {
    const projectId = get().projectId
    if (!projectId) {
      return Promise.resolve()
    }
    const previous = get().conversations
    const page = more && previous.kind === 'ready' ? previous.value : null
    return read(
      'conversations',
      async () => {
        const result = await bridge.listConversations({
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
      (result) => {
        const conversations =
          result.kind === 'ready'
            ? {
                ...result,
                value: {
                  ...result.value,
                  items: [
                    ...result.value.items.filter(isWorkspaceAgentConversation),
                    ...result.value.items.filter(
                      (room) => !isWorkspaceAgentConversation(room) && room.title === 'General'
                    ),
                    ...result.value.items.filter(
                      (room) => !isWorkspaceAgentConversation(room) && room.title !== 'General'
                    )
                  ]
                }
              }
            : result
        set({ conversations })
        if (conversations.kind === 'ready' && !get().conversationId) {
          const initial = conversations.value.items[0]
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
    const projectId = get().projectId
    if (!projectId) {
      return Promise.resolve()
    }
    const previous = get().proposals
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
  const { loadPlanVersions, readPlanVersion, loadPlanVersion } =
    createAssistantPlanVersions(runtime)
  const loadPlans = (more = false) => {
    const projectId = get().projectId
    if (!projectId) {
      return Promise.resolve()
    }
    const previous = get().plans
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
    loadMemoryStatus
  })
  const selectProject = async (projectId: ProjectId) => {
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
      conversations: { kind: 'idle' },
      messages: { kind: 'idle' },
      messageHistory: 'latest',
      context: { kind: 'idle' },
      memoryStatus: { kind: 'idle' },
      contextHistory: { kind: 'idle' },
      proposals: { kind: 'idle' },
      plans: { kind: 'idle' },
      planVersions: { kind: 'idle' },
      planVersion: { kind: 'idle' },
      planSelection: null,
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
    runtime.invalidate('conversation')
    runtime.close('turn')
    set({
      conversationId,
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
