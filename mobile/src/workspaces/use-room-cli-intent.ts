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
import { useDeviceExecutionHosts } from './use-device-execution-hosts'

// The contract package builds with zod 3; z.infer from zod 4 on its schemas degrades to unknown.
type Capabilities = ReturnType<typeof CapabilitiesSchema.parse>

export function useRoomCliIntent({
  bridge,
  projectId,
  pairedHostId,
  owner,
  plan,
  text,
  hasImages,
  capabilities
}: {
  bridge: ProjectAssistantBridge
  projectId: ProjectId
  pairedHostId: string
  owner: boolean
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
    pairedHostId,
    Boolean(request && !hasImages && owner && roomCliSupported)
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
  const cli =
    request && !hasImages && target
      ? RoomCliIntentSchema.safeParse({ ...request, version: 2, hostId: target.id })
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
    if (!owner) {
      return t(
        'home.workspaceOwnerOnlyCli',
        'Only the workspace owner can run a local agent in a conversation.'
      )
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
    roomCli: cli?.success ? cli.data : undefined,
    cliProblem,
    executionBlocked
  }
}
