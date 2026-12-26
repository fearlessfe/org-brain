import { useCallback, useState } from 'react'
import { callableRoomCliAgents } from '../../../../shared/project-assistant-agent-mention'
import { selectEligibleV2Host } from '@/store/project-assistant/assistant-local-dispatches'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'

export function useAgentMentions(
  store: ProjectAssistantStore,
  state: AssistantState,
  canRunCli: boolean
) {
  const agentHost = canRunCli ? selectEligibleV2Host(state).selectedHost : null
  const [findingAgents, setFindingAgents] = useState(false)
  const refreshMentionAgents = useCallback(() => {
    const cloudProjectId = state.projectId
    if (!cloudProjectId) {
      return
    }
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    const refresh = async (attempt: number) => {
      await store.loadExecutionHosts()
      const current = store.getState()
      if (cancelled || current.projectId !== cloudProjectId) {
        return
      }
      const { selectedHost } = selectEligibleV2Host(current)
      if (
        attempt >= 3 ||
        callableRoomCliAgents(selectedHost).length ||
        current.localExecution.hostId
      ) {
        setFindingAgents(false)
        return
      }
      // A new project may need its first desktop registration and dispatch poll.
      if (attempt === 0) {
        void window.api?.projectAssistantLocalSync
          ?.getHostStatus({ cloudProjectId })
          .catch(() => {})
      }
      timer = setTimeout(() => void refresh(attempt + 1), 1000 * (attempt + 1))
    }
    setFindingAgents(true)
    void refresh(0)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [state.projectId, store])
  return { agents: callableRoomCliAgents(agentHost), findingAgents, refreshMentionAgents }
}
