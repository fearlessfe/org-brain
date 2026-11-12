import type { ConversationId, PlanId, ProjectId } from '@orca-cloud/project-assistant-contract'
import type { AssistantRuntime } from './assistant-runtime'
import { createProjectSubscription } from './assistant-project-subscription'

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
      (conversations) => set({ conversations })
    )
  }
  const loadMessages = (more = false) => {
    const conversationId = get().conversationId
    if (!conversationId) {
      return Promise.resolve()
    }
    const previous = get().messages
    const page = more && previous.kind === 'ready' ? previous.value : null
    return read(
      'messages',
      async () => {
        const result = await bridge.listMessages({
          conversationId,
          limit: 100,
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
      (messages) => {
        set({ messages })
        if (messages.kind === 'ready') {
          onMessagesLoaded()
        }
      },
      'conversation'
    )
  }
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
      (plans) => set({ plans })
    )
  }
  const loadPlanVersions = (planId: PlanId, more = false) => {
    const previous = get().planVersions
    const page =
      more &&
      previous.kind === 'ready' &&
      previous.value.items.every((item) => item.planId === planId)
        ? previous.value
        : null
    return read(
      'planVersions',
      async () => {
        const result = await bridge.listPlanVersions({
          planId,
          limit: 50,
          cursor: page?.nextCursor ?? undefined
        })
        if (result.kind === 'ok' && page) {
          return {
            kind: 'ok',
            value: {
              ...result.value,
              items: [
                ...page.items,
                ...result.value.items.filter(
                  (item) => !page.items.some((old) => old.version === item.version)
                )
              ]
            }
          }
        }
        return result
      },
      (planVersions) => set({ planVersions })
    )
  }
  const loadPlanVersion = (planId: PlanId, version: number) =>
    read(
      'planVersion',
      () => bridge.getPlanVersion({ planId, version }),
      (planVersion) => set({ planVersion })
    )
  const refreshProject = async () => {
    await Promise.all([loadConversations(), loadContext(), loadProposals(), loadPlans()])
  }
  const watchProject = createProjectSubscription(runtime, {
    loadProjects,
    loadContext,
    loadProposals,
    loadPlans,
    loadConversations,
    loadMessages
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
      context: { kind: 'idle' },
      contextHistory: { kind: 'idle' },
      proposals: { kind: 'idle' },
      plans: { kind: 'idle' },
      planVersions: { kind: 'idle' },
      planVersion: { kind: 'idle' },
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
      turn: null,
      pending: null,
      actionError: null
    })
    await loadMessages()
  }
  return {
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
