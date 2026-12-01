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
  enabled = true
}: {
  children: ReactNode
  bridge?: ProjectAssistantBridge
  enabled?: boolean
}) {
  const [store] = useState(() => {
    const availableBridge = bridge ?? window.api?.projectAssistant
    return availableBridge ? createProjectAssistantStore(availableBridge) : null
  })
  useEffect(() => {
    if (!enabled || !store) {
      return
    }
    void store.start()
    return store.dispose
  }, [store, enabled])
  return <AssistantStoreContext.Provider value={store}>{children}</AssistantStoreContext.Provider>
}

export function useProjectAssistantContext() {
  return useContext(AssistantStoreContext)
}

export function useAssistantState(store: ProjectAssistantStore) {
  return useSyncExternalStore(store.subscribe, store.getState)
}
