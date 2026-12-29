import { Folder, Laptop } from 'lucide-react'
import { useEffect, useState } from 'react'
import type {
  parseRoomCliRequest,
  WorkspaceRepositoryItem
} from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useDelayedBusy } from './use-repository-row-actions'
import { roomHostLabel } from './RoomAgentPicker'
import { useTranslate } from '@/i18n/use-translate'
import { selectEligibleV2Host } from '@/store/project-assistant/assistant-local-dispatches'
import type { RoomTaskLocation } from '@/store/project-assistant/assistant-room-drafts'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { callableRoomCliAgents } from '../../../../shared/project-assistant-agent-mention'

export function useRoomTargetChoice(
  state: AssistantState,
  store: ProjectAssistantStore,
  request: ReturnType<typeof parseRoomCliRequest>,
  busy: boolean,
  selection: RoomTaskLocation | undefined,
  pickedHostId?: string
) {
  const t = useTranslate()
  const { selectedHost, v2Hosts } = selectEligibleV2Host(state)
  const matching = request?.host ? v2Hosts.filter((host) => host.label === request.host) : []
  const pinnedHostId = pickedHostId ?? selection?.hostId
  const host = pinnedHostId
    ? v2Hosts.find((item) => item.id === pinnedHostId)
    : request?.host
      ? matching.length === 1
        ? matching[0]
        : undefined
      : selectedHost
  const project = state.selectedProject
  const projectId =
    request && host && (pickedHostId || project?.repositories?.length) ? project?.id : undefined
  const [loaded, setLoaded] = useState<{
    revision: number
    items: WorkspaceRepositoryItem[] | null
  }>()
  const [retry, setRetry] = useState(0)
  const revision = project?.revision
  useEffect(() => {
    let active = true
    setLoaded(undefined)
    if (projectId && revision !== undefined) {
      void store.listProjectRepositories(projectId).then((result) => {
        if (active) {
          setLoaded({ revision, items: result.kind === 'ok' ? result.value.items : null })
        }
      })
    }
    return () => {
      active = false
    }
  }, [projectId, revision, store, retry])

  const caps = host?.capabilities
  const items = loaded?.revision === revision ? loaded?.items : undefined
  const ready = (items ?? []).filter((item) =>
    caps?.readyRepositoryIds?.includes(item.repositoryId)
  )
  const options = ready.map((item) => ({
    value: item.repositoryId,
    label: ready.some((other) => other !== item && other.name === item.name)
      ? item.repositoryUrl.startsWith('local-git://')
        ? [item.name, item.repositoryId.slice(0, 6)].join(' · ')
        : item.repositoryUrl
      : item.name
  }))
  const supportsFolder = request?.stages.every((stage) =>
    caps?.temporaryWorkspaceAgents?.some((agent) => agent === stage.agent)
  )
  if (supportsFolder && caps?.projectWorkspace) {
    options.unshift({ value: 'folder', label: t('projectAssistant.folderTitle', 'Project folder') })
  } else if (supportsFolder && (!projectId || items?.length === 0)) {
    options.push({
      value: 'temporary',
      label: t('projectAssistant.taskTemporary', 'Temporary folder')
    })
  }

  const agents = callableRoomCliAgents(host ?? null)
  const unavailable =
    pinnedHostId &&
    (!host ||
      (request?.host && request.host !== host.label) ||
      request?.stages.some((stage) => !agents.includes(stage.agent)))
  const loading = Boolean(projectId && items === undefined)
  const showLoading = useDelayedBusy(loading)
  const problem = unavailable
    ? t(
        'projectAssistant.taskAgentUnavailable',
        'Agent unavailable. Choose another agent or refresh.'
      )
    : projectId && items === null
      ? t('projectAssistant.taskLoadFailed', 'Could not load task locations.')
      : (pickedHostId || (projectId && items?.length)) && !loading && !options.length
        ? t('projectAssistant.taskNoLocation', 'No task location is ready on this computer.')
        : null
  const selected = selection?.hostId === host?.id ? selection?.value : undefined
  const value = selected
    ? options.find((option) => option.value === selected)?.value
    : ready.length === 1
      ? ready[0].repositoryId
      : options.length === 1 && !items?.length
        ? options[0].value
        : undefined
  const target = request && host && value ? { hostId: host.id, value } : undefined
  const hostId = target?.hostId
  const location = target?.value
  useEffect(() => {
    if (hostId && location && !selection && !loading && !problem) {
      store.drafts.edit(state, { target: { hostId, value: location } })
    }
  }, [hostId, location, loading, problem, selection, state, store])
  const title = t('projectAssistant.repoTaskTarget', 'Task location')
  const choice = request && (
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      {host && (
        <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 px-1">
          <Laptop className="size-3.5 shrink-0" />
          <span className="truncate">{roomHostLabel(host, v2Hosts)}</span>
        </span>
      )}
      {problem ? (
        <>
          <span role="alert">{problem}</span>
          <Button
            type="button"
            variant="link"
            size="xs"
            disabled={busy}
            onClick={() => {
              void store.loadExecutionHosts()
              setRetry((current) => current + 1)
            }}
          >
            {t('projectAssistant.retry', 'Retry')}
          </Button>
        </>
      ) : loading ? (
        showLoading && <span role="status">{t('projectAssistant.loading', 'Loading…')}</span>
      ) : options.length === 1 && value ? (
        <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 px-1 text-foreground">
          <Folder className="size-3.5 shrink-0" />
          <span className="truncate">{options[0].label}</span>
        </span>
      ) : (
        host &&
        options.length > 0 && (
          <Select
            disabled={busy}
            value={value ?? ''}
            onValueChange={(next) =>
              store.drafts.edit(state, { target: { hostId: host.id, value: next } })
            }
          >
            <SelectTrigger size="xs" aria-label={title} className="max-w-full">
              <Folder className="size-3.5" />
              <SelectValue placeholder={title} />
            </SelectTrigger>
            <SelectContent position="popper" side="top" align="start">
              {options.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )
      )}
    </div>
  )
  return {
    choice,
    required: Boolean(request && (loading || problem || (options.length && !value))),
    target
  }
}
