import { useEffect, useState } from 'react'
import {
  parseRoomCliRequest,
  type WorkspaceRepositoryItem
} from '@orca-cloud/project-assistant-contract'
import { useTranslate } from '@/i18n/use-translate'
import { selectEligibleV2Host } from '@/store/project-assistant/assistant-local-dispatches'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { WorkChoice } from './PlanWorkFields'

export function useRoomTargetChoice(
  state: AssistantState,
  store: ProjectAssistantStore,
  text: string,
  busy: boolean
) {
  const t = useTranslate()
  const request = parseRoomCliRequest(text)
  const { selectedHost, v2Hosts } = selectEligibleV2Host(state)
  const matching = request?.host ? v2Hosts.filter((host) => host.label === request.host) : []
  const host = request?.host ? (matching.length === 1 ? matching[0] : undefined) : selectedHost
  const project = state.selectedProject
  const projectId = request && host && project?.repositories?.length ? project.id : undefined
  const [items, setItems] = useState<WorkspaceRepositoryItem[]>([])
  const [selection, setSelection] = useState<{ hostId: string; value: string }>()
  useEffect(() => {
    let active = true
    setItems([])
    if (projectId) {
      void store.listProjectRepositories(projectId).then((result) => {
        if (active && result.kind === 'ok') {
          setItems(result.value.items)
        }
      })
    }
    return () => {
      active = false
    }
  }, [projectId, project?.revision, store])
  const caps = host?.capabilities
  const ready = items.filter((item) => caps?.readyRepositoryIds?.includes(item.repositoryId))
  const options = ready.map((item) => ({
    value: item.repositoryId,
    label: ready.some((other) => other !== item && other.name === item.name)
      ? item.repositoryUrl.startsWith('local-git://')
        ? [item.name, item.repositoryId.slice(0, 6)].join(' · ')
        : item.repositoryUrl
      : item.name
  }))
  const canUseFolder =
    caps?.projectWorkspace &&
    request?.stages.every((stage) =>
      caps.temporaryWorkspaceAgents?.some((agent) => agent === stage.agent)
    )
  if (canUseFolder) {
    options.unshift({ value: 'folder', label: t('projectAssistant.folderTitle', 'Project folder') })
  }
  const selected =
    selection && selection.hostId === host?.id && options.some((o) => o.value === selection.value)
      ? selection
      : undefined
  const target =
    selected ??
    (host && !selection && ready.length === 1
      ? { hostId: host.id, value: ready[0].repositoryId }
      : undefined)
  const choice =
    host && projectId && options.length > 0 ? (
      <WorkChoice
        title={t('projectAssistant.repoTaskTarget', 'Task location')}
        options={options}
        disabled={busy}
        value={target?.value ?? ''}
        change={(value) => setSelection({ hostId: host.id, value })}
      />
    ) : null
  return {
    choice,
    required: Boolean(choice && !target),
    target: projectId ? target : undefined,
    clear: () => setSelection(undefined)
  }
}
