import type { ProjectId } from '@orca-cloud/project-assistant-contract'
import type { AssistantRuntime } from './assistant-runtime'

export function createAssistantRecentSelection({ get }: AssistantRuntime) {
  const visits = new Map<string, string>()

  function storageKey(projectId?: ProjectId) {
    const { session } = get()
    if (session.kind === 'ready' && session.value.kind === 'signed-in') {
      return `orca:project-assistant:recent:${session.value.subject}:${projectId ?? 'workspace'}`
    }
    return null
  }

  return {
    read(projectId?: ProjectId) {
      const key = storageKey(projectId)
      if (!key) {
        return null
      }
      try {
        return localStorage.getItem(key) ?? visits.get(key) ?? null
      } catch {
        return visits.get(key) ?? null
      }
    },
    record(id: string, projectId?: ProjectId) {
      const key = storageKey(projectId)
      if (key) {
        visits.set(key, id)
        try {
          localStorage.setItem(key, id)
        } catch {
          // Selection still works when storage is unavailable.
        }
      }
    }
  }
}
