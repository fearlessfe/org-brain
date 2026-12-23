import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import {
  CapabilitiesSchema,
  RoomCliIntentSchema,
  parseRoomCliRequest,
  suggestRoomCliRequest,
  supportsRoomCli,
  type ProjectAssistantBridge,
  type ProjectId
} from '@orca-cloud/project-assistant-contract'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { valueOf } from './workspace-service'
import { useDeviceExecutionHosts } from './use-device-execution-hosts'

// The contract package builds with zod 3; z.infer from zod 4 on its schemas degrades to unknown.
type Capabilities = ReturnType<typeof CapabilitiesSchema.parse>

export function useRoomCliIntent({
  bridge,
  projectId,
  subject,
  apiOrigin,
  plan,
  text,
  hasImages,
  capabilities
}: {
  bridge: ProjectAssistantBridge
  projectId: ProjectId
  subject: string
  apiOrigin?: string
  plan: boolean
  text: string
  hasImages: boolean
  capabilities: {
    data: Capabilities | undefined
    error: Error | null
    isPending: boolean
  }
}) {
  const t = useMobileTranslation()
  const request = plan ? null : parseRoomCliRequest(text)
  const suggested = plan ? null : suggestRoomCliRequest(text)
  const roomCliSupported = Boolean(capabilities.data && supportsRoomCli(capabilities.data))
  const hosts = useDeviceExecutionHosts(
    bridge,
    projectId,
    Boolean(request && !hasImages && roomCliSupported),
    { expectedSubject: subject, apiOrigin }
  )
  const labelMatches = hosts.data?.filter((host) => !request?.host || host.label === request.host)
  const matches = labelMatches?.filter(
    (host) =>
      host.roomStageAgents === undefined ||
      (host.roomStageAgents !== null &&
        (request?.stages.every((stage) => host.roomStageAgents?.includes(stage.agent)) ?? true))
  )
  const [workerId, selectWorker] = useState<string>()
  const target = matches?.length === 1 ? matches[0] : matches?.find((host) => host.id === workerId)
  const checkRepositories = Boolean(
    request && !hasImages && roomCliSupported && target?.capabilities?.dispatchProtocolV2
  )
  const repositories = useQuery({
    queryKey: ['room-cli-repositories', apiOrigin, subject, projectId],
    enabled: checkRepositories,
    queryFn: () => valueOf(bridge.listProjectRepositories({ projectId })),
    refetchInterval: 10000
  })
  const [selection, setSelection] = useState<{ hostId: string; repositoryId: string }>()
  const selectedId =
    selection && selection.hostId === target?.id ? selection.repositoryId : undefined
  const ready = new Set(target?.capabilities?.readyRepositoryIds)
  const candidates = checkRepositories
    ? (repositories.data?.items.filter((item) => ready.has(item.repositoryId)) ?? [])
    : []
  const repository = selectedId
    ? candidates.find((item) => item.repositoryId === selectedId)
    : candidates.length === 1
      ? candidates[0]
      : undefined
  const cli =
    request && !hasImages && target && (!checkRepositories || repository)
      ? RoomCliIntentSchema.safeParse({
          ...request,
          version: 2,
          hostId: target.id,
          repositoryId: repository?.repositoryId
        })
      : null
  const legacyMayExecute =
    Boolean(suggested) &&
    capabilities.data?.model.kind === 'supported' &&
    capabilities.data.model.revision.endsWith(':room-cli-v1')
  const unsupported = t(
    'home.workspaceDeviceCliUnavailable',
    'This workspace service cannot run a local agent on the selected computer.'
  )

  function executionProblem() {
    if (!request) {
      if (!suggested) {
        return null
      }
      if (capabilities.error) {
        return capabilities.error.message
      }
      return legacyMayExecute ? unsupported : null
    }
    if (hasImages) {
      return unsupported
    }
    if (capabilities.isPending) {
      return null
    }
    if (capabilities.error) {
      return capabilities.error.message
    }
    if (!roomCliSupported) {
      return unsupported
    }
    if (hosts.problem) {
      return hosts.problem
    }
    if (labelMatches?.length === 0) {
      return t(
        'home.workspaceNoHosts',
        'Pair a computer in this workspace’s execution host settings and start orca project worker on that computer.'
      )
    }
    if (labelMatches && labelMatches.length > 0 && matches?.length === 0) {
      return labelMatches.every((host) => host.roomStageAgents === null)
        ? t(
            'home.workspaceAgentsStale',
            'This computer has not reported its agents recently. Keep orca project worker running on it.'
          )
        : t('home.workspaceNoAgent', 'This computer reports no available agents.')
    }
    if (matches && matches.length > 1 && !target) {
      return t('home.workspaceWorkerAmbiguous', 'Choose a worker on this computer.')
    }
    if (checkRepositories) {
      if (repositories.error) {
        return repositories.error.message
      }
      if (repositories.isPending) {
        return null
      }
      if (!repositories.data.items.length) {
        return t(
          'home.workspaceAddRepository',
          'This project has no repositories. Add one on your paired computer, then check again.'
        )
      }
      if (!candidates.length) {
        return t(
          'home.workspaceConfirmRepository',
          'No project repository is ready. Confirm a repository in Orca on your paired computer, then check again.'
        )
      }
      if (selectedId && !repository) {
        return t(
          'home.workspaceRepositoryChanged',
          'The selected repository is no longer ready. Which repository should I use instead?'
        )
      }
      if (!repository) {
        return t(
          'home.workspaceChooseRepository',
          'Multiple repositories are ready. Which one should I use?'
        )
      }
    }
    return cli && !cli.success
      ? t('home.workspaceInvalidStages', 'Include an instruction for each requested agent.')
      : null
  }

  const cliProblem = executionProblem()
  const executionBlocked = Boolean(
    cliProblem || (request && !cli?.success) || (!request && suggested && capabilities.isPending)
  )
  return {
    request,
    matches,
    target,
    selectWorker,
    candidates,
    repository,
    selectRepository: (repositoryId: string) => {
      if (target) {
        setSelection({ hostId: target.id, repositoryId })
      }
    },
    clearRepository: () => setSelection(undefined),
    recheck:
      checkRepositories && (repositories.error || (!repositories.isPending && !candidates.length))
        ? () => {
            void hosts.refetch()
            void repositories.refetch()
          }
        : undefined,
    checking: hosts.isFetching || repositories.isFetching,
    roomCli: cli?.success ? cli.data : undefined,
    cliProblem,
    executionBlocked
  }
}
