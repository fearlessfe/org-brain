import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode
} from 'react'
import type { ProjectAssistantBridge } from '@orca-cloud/project-assistant-contract'
import {
  createProjectAssistantStore,
  type ProjectAssistantStore
} from '@/store/project-assistant/project-assistant-store'

const AssistantStoreContext = createContext<ProjectAssistantStore | null>(null)

export function ProjectAssistantProvider({
  children,
  bridge,
  workspaceActive = true
}: {
  children: ReactNode
  bridge?: ProjectAssistantBridge
  workspaceActive?: boolean
}) {
  const [store] = useState(() => {
    const accountBridge = bridge ?? window.api?.projectAssistant
    return accountBridge ? createProjectAssistantStore(accountBridge) : null
  })
  useEffect(() => {
    if (!store) {
      return
    }
    void store.start(workspaceActive)
    return store.dispose
  }, [store, workspaceActive])
  return <AssistantStoreContext.Provider value={store}>{children}</AssistantStoreContext.Provider>
}

export function useProjectAssistantContext() {
  return useContext(AssistantStoreContext)
}

export function useAssistantState(store: ProjectAssistantStore) {
  return useSyncExternalStore(store.subscribe, store.getState)
}

const subscribeUnavailable = () => () => {}

export function useWorkspaceAccountSession() {
  const store = useProjectAssistantContext()
  return useSyncExternalStore(
    store?.subscribe ?? subscribeUnavailable,
    () => store?.getState().session
  )
}
