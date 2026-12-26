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
import {
  applyAgentMention,
  callableRoomCliAgents,
  findAgentMention,
  matchingRoomCliAgents,
  type RoomCliAgent
} from '../../../src/shared/project-assistant-agent-mention'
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
  setText,
  hasImages,
  capabilities
}: {
  bridge: ProjectAssistantBridge
  projectId: ProjectId
  subject: string
  apiOrigin?: string
  plan: boolean
  text: string
  setText: (text: string) => void
  hasImages: boolean
  capabilities: {
    data: Capabilities | undefined
    error: Error | null
    isPending: boolean
  }
}) {
  const t = useMobileTranslation()
  const [caret, setCaret] = useState<number | null>(text.length)
  const [pendingSelection, setPendingSelection] = useState<{ start: number; end: number }>()
  const request = plan ? null : parseRoomCliRequest(text)
  const suggested = plan ? null : suggestRoomCliRequest(text)
  const roomCliSupported = Boolean(capabilities.data && supportsRoomCli(capabilities.data))
  const mention =
    !plan && !hasImages && roomCliSupported && caret !== null ? findAgentMention(text, caret) : null
  const hosts = useDeviceExecutionHosts(
    bridge,
    projectId,
    Boolean((request || mention) && !hasImages && roomCliSupported),
    { expectedSubject: subject, apiOrigin }
  )
  const labelMatches = hosts.data?.filter((host) => !request?.host || host.label === request.host)
  const matches = labelMatches?.filter((host) => {
    if (!host.capabilities?.dispatchProtocolV2 && host.roomStageAgents === undefined) {
      return true
    }
    const available = callableRoomCliAgents(host)
    return request?.stages.every((stage) => available.includes(stage.agent)) ?? true
  })
  const [workerId, selectWorker] = useState<string>()
  const target = matches?.length === 1 ? matches[0] : matches?.find((host) => host.id === workerId)
  const agents = callableRoomCliAgents(target ?? null)
  const suggestions = mention ? matchingRoomCliAgents(agents, mention.query) : []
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
  const folderSupported =
    checkRepositories &&
    request?.stages.every((stage) =>
      target?.capabilities?.temporaryWorkspaceAgents?.some((agent) => agent === stage.agent)
    )
  const canSelectFolder = Boolean(
    folderSupported && target?.capabilities?.projectWorkspace && repositories.data?.items.length
  )
  const withoutRepository =
    (canSelectFolder && selectedId === 'folder') ||
    (folderSupported && !selectedId && repositories.data?.items.length === 0)
  const projectWorkspace = withoutRepository && target?.capabilities?.projectWorkspace
  const cli =
    request && !hasImages && target && (!checkRepositories || repository || withoutRepository)
      ? RoomCliIntentSchema.safeParse({
          ...request,
          version: 2,
          hostId: target.id,
          repositoryId: repository?.repositoryId,
          ...(projectWorkspace
            ? { projectWorkspace: true }
            : withoutRepository && { temporaryWorkspace: true })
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
    if (!request && !mention) {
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
    if (mention && target && !agents.length) {
      return t('home.workspaceNoAgent', 'This computer reports no available agents.')
    }
    if (checkRepositories) {
      if (repositories.error) {
        return repositories.error.message
      }
      if (repositories.isPending) {
        return null
      }
      if (selectedId && !repository && !withoutRepository) {
        return t(
          'home.workspaceRepositoryChanged',
          'The selected repository is no longer ready. Which repository should I use instead?'
        )
      }
      if (!repositories.data.items.length && !withoutRepository) {
        return t(
          'home.workspaceTemporaryUnavailable',
          'Update Orca on your computer to run this agent without a repository.'
        )
      }
      if (!withoutRepository && !candidates.length) {
        return t(
          'home.workspaceConfirmRepository',
          'No project repository is ready. Confirm a repository in Orca on your paired computer, then check again.'
        )
      }
      if (!withoutRepository && !repository) {
        return t(
          'home.workspaceChooseRepository',
          'Multiple repositories are ready. Which one should I use?'
        )
      }
    }
    if (request?.stages.at(-1)?.instruction === '') {
      return null
    }
    return !mention && cli && !cli.success
      ? t('home.workspaceInvalidStages', 'Include an instruction for each requested agent.')
      : null
  }

  const cliProblem = executionProblem()
  const executionBlocked = Boolean(
    mention ||
    cliProblem ||
    (request && !cli?.success) ||
    (!request && suggested && capabilities.isPending)
  )
  return {
    request,
    mention,
    suggestions,
    findingAgents: mention && hosts.isPending,
    canSelectFolder,
    projectWorkspace,
    temporaryWorkspace: withoutRepository && !projectWorkspace,
    pendingSelection,
    onSelectionChange: ({ start, end }: { start: number; end: number }) => {
      setCaret(start === end ? start : null)
      setPendingSelection(undefined)
    },
    chooseAgent: (agent: RoomCliAgent) => {
      if (!mention) {
        return
      }
      const next = applyAgentMention(text, mention, agent)
      setText(next.value)
      setCaret(next.caret)
      setPendingSelection({ start: next.caret, end: next.caret })
    },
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
      !withoutRepository &&
      checkRepositories &&
      (repositories.error || (!repositories.isPending && !candidates.length))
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
