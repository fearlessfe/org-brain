import type { OperationInput } from '@orca-cloud/project-assistant-contract'
import type { AssistantRuntime } from './assistant-runtime'
import { safely, type WorkspacePage } from './assistant-state'

function pageKey(subject: string) {
  return `orca:project-assistant:page:${subject}`
}

export function createWorkspaceNavigation(runtime: AssistantRuntime) {
  const { bridge, get, set } = runtime
  let navigation = 0
  const showWorkspacePage = (workspacePage: WorkspacePage) => {
    const { session } = get()
    if (session.kind === 'ready' && session.value.kind === 'signed-in') {
      try {
        localStorage.setItem(pageKey(session.value.subject), workspacePage)
      } catch {
        // Navigation still works without persistence.
      }
    }
    if (workspacePage === get().workspacePage) {
      return
    }
    navigation++
    set({ workspacePage, workDispatch: null, openInspection: null })
  }
  const captureWorkspacePage = () => {
    const current = navigation
    const { roomAccessRevision } = get()
    const valid = runtime.capture('session')
    return () =>
      valid() && current === navigation && get().roomAccessRevision === roomAccessRevision
  }
  return {
    showWorkspacePage,
    async restoreWorkspacePage(untouched: () => boolean) {
      const valid = captureWorkspacePage()
      const { session, workCapabilities } = get()
      if (
        session.kind !== 'ready' ||
        session.value.kind !== 'signed-in' ||
        workCapabilities.kind !== 'ready'
      ) {
        return
      }
      const features = workCapabilities.value
      let page: string | null
      try {
        page = localStorage.getItem(pageKey(session.value.subject))
      } catch {
        return
      }
      if (page === null && features.personalWork) {
        const count = await safely(() => bridge.listMyWork({ countOnly: true }))
        if (count.kind !== 'ok') {
          return
        }
        page = count.value.badgeCount > 0 || count.value.hasRisk ? 'work' : 'project'
      }
      if (valid() && untouched() && get().workspacePage === 'project') {
        showWorkspacePage(
          page === 'work' && features.personalWork
            ? 'work'
            : page === 'memory' && features.visibleMemory
              ? 'memory'
              : 'project'
        )
      }
    },
    captureWorkspacePage,
    probeWorkCapabilities: () =>
      runtime.read(
        'workCapabilities',
        () => bridge.getWorkCapabilities({}),
        (workCapabilities) => {
          const page = get().workspacePage
          const available =
            workCapabilities.kind === 'ready' &&
            (page === 'work'
              ? workCapabilities.value.personalWork
              : workCapabilities.value.visibleMemory)
          set({
            workCapabilities,
            ...(workCapabilities.kind !== 'loading' &&
            (workCapabilities.kind !== 'ready' || !workCapabilities.value.personalWork)
              ? { workCount: null, workRisk: false }
              : {}),
            ...(!available && page !== 'project' && workCapabilities.kind !== 'loading'
              ? { workspacePage: 'project' as const }
              : {})
          })
        },
        'session'
      ),
    setWorkCount: (workCount: number | null, workRisk = false) => {
      if (get().workCount !== workCount || get().workRisk !== workRisk) {
        set({ workCount, workRisk })
      }
    },
    listMyWork: (input: OperationInput<'listMyWork'>) => safely(() => bridge.listMyWork(input)),
    readWorkDispatch: (input: OperationInput<'getLocalDispatch'>) =>
      safely(() => bridge.getLocalDispatch(input)),
    updateMyWork: (input: OperationInput<'updateMyWork'>) =>
      safely(() => bridge.updateMyWork(input)),
    planReviewRequest: (input: OperationInput<'planReviewRequest'>) =>
      safely(() => bridge.planReviewRequest(input)),
    resolveWorkTarget: (input: OperationInput<'resolveWorkTarget'>) =>
      safely(() => bridge.resolveWorkTarget(input)),
    searchVisibleMemory: (input: OperationInput<'searchVisibleMemory'>) =>
      safely(() => bridge.searchVisibleMemory(input))
  }
}
