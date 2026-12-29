import { loadRoomChatCapabilities } from './assistant-messages'
import { createAssistantUserRequests } from './assistant-user-requests'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import type {
  ContextPatch,
  ContextProposal,
  OperationInput,
  Project,
  ProjectAssistantBridge
} from '@orca-cloud/project-assistant-contract'
import { createMessageImageCache } from './assistant-image-cache'
import { createAssistantRuntime } from './assistant-runtime'
import { createAssistantCatalog } from './assistant-catalog'
import { createAssistantRepositories } from './assistant-repositories'
import { createAssistantTurns } from './assistant-turns'
import { createSourceReader } from './assistant-source'
import { createAssistantSecrets } from './assistant-secrets'
import {
  safely,
  type AssistantState,
  type AssistantTab,
  type DeliveryCheckDraft,
  type Session
} from './assistant-state'

export function createProjectAssistantStore(bridge: ProjectAssistantBridge) {
  const runtime = createAssistantRuntime(bridge)
  const catalog = createAssistantCatalog(runtime, () => void turns.restoreLatestTurn())
  const secrets = createAssistantSecrets(runtime)
  const userRequests = createAssistantUserRequests(runtime)
  const probeInteractions = async () => {
    await Promise.all([secrets.probe(), userRequests.probe()])
  }
  const turns = createAssistantTurns(runtime, catalog, probeInteractions)
  const { get, set, mutate } = runtime
  const imageCache = createMessageImageCache(bridge)
  let sessionEvents = 0
  let workspaceActive = true
  const acceptSession = (session: Session, resumeExisting = false) => {
    sessionEvents++
    const current = get().session
    if (
      current.kind === 'ready' &&
      current.value.kind === session.kind &&
      (session.kind === 'signed-out' ||
        (current.value.kind === 'signed-in' && current.value.subject === session.subject))
    ) {
      if (
        session.kind === 'signed-in' &&
        current.value.kind === 'signed-in' &&
        session.email !== current.value.email
      ) {
        set({ session: { kind: 'ready', value: session } })
      }
      if (workspaceActive && resumeExisting && session.kind === 'signed-in') {
        if (get().projectId) {
          void catalog.resumeProject()
          void turns.restoreLatestTurn()
        } else {
          void catalog.loadProjects()
        }
        void loadRoomChatCapabilities(runtime, catalog.loadMessages)
        void probeInteractions()
      }
      return
    }
    imageCache.clear()
    runtime.reset(session)
    if (workspaceActive && session.kind === 'signed-in') {
      void catalog.loadProjects()
      void loadRoomChatCapabilities(runtime, catalog.loadMessages)
      void probeInteractions()
    }
  }
  const start = async (loadWorkspace = workspaceActive) => {
    workspaceActive = loadWorkspace
    runtime.activate()
    runtime.retain(
      'session',
      bridge.onSessionChanged((session) => acceptSession(session))
    )
    const valid = runtime.capture('session')
    const revision = sessionEvents
    const hadReadySession = get().session.kind === 'ready'
    if (!hadReadySession) {
      set({ session: { kind: 'loading' } })
    }
    const result = await safely(() => bridge.getSession({}))
    if (!valid() || revision !== sessionEvents) {
      return
    }
    if (result.kind === 'error') {
      if (!hadReadySession) {
        set({ session: result })
      } else {
        set({ actionError: result.error })
      }
    } else {
      acceptSession(result.value, hadReadySession)
    }
  }
  const auth = {
    signIn: (input: Parameters<ProjectAssistantBridge['signIn']>[0]) =>
      mutate('sign-in', () => bridge.signIn(input), acceptSession, 'session'),
    signUp: (input: Parameters<ProjectAssistantBridge['signUp']>[0]) =>
      mutate(
        'sign-up',
        () => bridge.signUp(input),
        () => {},
        'session'
      ),
    requestPasswordReset: (email: string) =>
      mutate(
        'password-reset',
        () => bridge.requestPasswordReset({ email }),
        () => {},
        'session'
      ),
    updatePassword: (password: string) =>
      mutate(
        'update-password',
        () => bridge.updatePassword({ password }),
        () => {},
        'session'
      ),
    signOut: async () => {
      imageCache.clear()
      runtime.reset({ kind: 'signed-out' })
      await mutate(
        'sign-out',
        () => bridge.signOut({}),
        () => {},
        'session'
      )
    }
  }
  return {
    getState: get,
    drafts: runtime.drafts,
    subscribe: runtime.subscribe,
    start,
    dispose: runtime.dispose,
    auth,
    secrets,
    userRequests,
    ...catalog,
    ...createAssistantRepositories(runtime, catalog.loadProjects),
    ...turns,
    clearError: () => set({ actionError: null }),
    setActiveTab: (activeTab: AssistantTab) => {
      set({ activeTab })
      if (activeTab === 'repositories') {
        void catalog.loadProjects()
      }
    },
    setOpenInspection: (value: AssistantState['openInspection']) => set({ openInspection: value }),
    openLocalSessionPane: (localSessionPane: NonNullable<AssistantState['localSessionPane']>) =>
      set({ localSessionPane }),
    closeLocalSessionPane: () => set({ localSessionPane: null }),
    setInspectionDraft: (key: string, checks: DeliveryCheckDraft[] | null) => {
      const next = { ...get().inspectionDrafts }
      if (checks === null) {
        delete next[key]
      } else {
        next[key] = checks
      }
      set({ inspectionDrafts: next })
    },
    closeSource: () => {
      runtime.cancelRead('source')
      set({ source: { kind: 'idle' } })
    },
    getMessageImage: imageCache.get,
    showSource: createSourceReader(runtime),
    showSnapshot: (snapshotId: OperationInput<'getSnapshot'>['snapshotId']) => {
      set({ snapshot: { kind: 'loading' } })
      return runtime.read(
        'snapshot',
        () => bridge.getSnapshot({ snapshotId }),
        (snapshot) => set({ snapshot })
      )
    },
    showTurnSnapshot: (turnId: OperationInput<'getTurnSnapshot'>['turnId']) => {
      set({ snapshot: { kind: 'loading' } })
      return runtime.read(
        'snapshot',
        () => bridge.getTurnSnapshot({ turnId }),
        (snapshot) => set({ snapshot })
      )
    },
    closeSnapshot: () => {
      runtime.cancelRead('snapshot')
      set({ snapshot: { kind: 'idle' } })
    },
    createWorkspace: (name: string) =>
      mutate(
        'create-project',
        () => bridge.createProject({ name, requestId: createBrowserUuid() }),
        (project) => {
          set({ projects: { kind: 'ready', value: { items: [project], nextCursor: null } } })
          void catalog.selectProject(project.id)
          void catalog.loadProjects()
        },
        'session'
      ),
    updateProject: (project: Project, change: OperationInput<'updateProject'>['change']) =>
      mutate(
        'update-project',
        () =>
          bridge.updateProject({
            projectId: project.id,
            expectedRevision: project.revision,
            requestId: createBrowserUuid(),
            change
          }),
        (updated) => {
          set({ selectedProject: updated })
          void catalog.loadProjects()
        }
      ),
    createConversation: (title: string) => {
      const projectId = get().projectId
      return projectId
        ? mutate(
            'create-conversation',
            () => bridge.createConversation({ projectId, title, requestId: createBrowserUuid() }),
            (conversation) => {
              void catalog.selectConversation(conversation.id)
              void catalog.loadConversations()
            }
          )
        : Promise.resolve(false)
    },
    loadContextVersion: (version: number) => {
      const projectId = get().projectId
      return projectId
        ? runtime.read(
            'contextHistory',
            () => bridge.getContext({ projectId, version }),
            (contextHistory) => set({ contextHistory })
          )
        : Promise.resolve()
    },
    patchContext: (expectedVersion: number, patch: ContextPatch) => {
      const projectId = get().projectId
      return projectId
        ? mutate(
            'save-context',
            () =>
              bridge.patchContext({
                projectId,
                expectedVersion,
                patch,
                requestId: createBrowserUuid()
              }),
            (context) => {
              runtime.cancelRead('context')
              set({ context: { kind: 'ready', value: context } })
              void catalog.loadProjects()
            }
          )
        : Promise.resolve(false)
    },
    restoreContext: (expectedVersion: number, fromVersion: number) => {
      const projectId = get().projectId
      return projectId
        ? mutate(
            'restore-context',
            () =>
              bridge.restoreContext({
                projectId,
                expectedVersion,
                fromVersion,
                requestId: createBrowserUuid()
              }),
            (context) => {
              runtime.cancelRead('context')
              set({ context: { kind: 'ready', value: context } })
              void catalog.loadProjects()
            }
          )
        : Promise.resolve(false)
    },
    resolveProposal: (proposal: ContextProposal, decision: 'accept' | 'reject') =>
      mutate(
        'resolve-proposal',
        () =>
          bridge.resolveProposal({
            proposalId: proposal.id,
            expectedVersion: proposal.baseVersion,
            decision,
            requestId: createBrowserUuid()
          }),
        () => {
          void catalog.loadProposals()
          void catalog.loadContext()
        }
      )
  }
}
export type ProjectAssistantStore = ReturnType<typeof createProjectAssistantStore>
