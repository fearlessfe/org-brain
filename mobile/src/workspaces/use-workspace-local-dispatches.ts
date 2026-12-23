import {
  CapabilitiesSchema,
  supportsLocalDispatch,
  type ConversationId,
  type LocalDispatchRecord,
  type LocalExecutionGrant,
  type ProjectAssistantBridge,
  type ProjectId
} from '@orca-cloud/project-assistant-contract'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useDeviceExecutionHosts } from './use-device-execution-hosts'
import { valueOf } from './workspace-service'

type Capabilities = ReturnType<typeof CapabilitiesSchema.parse>

type MobileLocalExecMode = 'off' | 'inspect-only' | 'propose-modify'

export function useWorkspaceLocalDispatches({
  bridge,
  projectId,
  conversationId,
  subject,
  apiOrigin,
  plan,
  capabilitiesData
}: {
  bridge: ProjectAssistantBridge
  projectId: ProjectId
  conversationId: ConversationId
  subject: string
  apiOrigin?: string
  plan: boolean
  capabilitiesData: Capabilities | undefined
}) {
  const t = useMobileTranslation()
  const [localExecMode, setLocalExecMode] = useState<MobileLocalExecMode>('off')
  const supported = Boolean(capabilitiesData && supportsLocalDispatch(capabilitiesData))

  const dispatchesQuery = useQuery({
    queryKey: ['local-dispatches', conversationId],
    enabled: supported && typeof bridge.listConversationLocalDispatches === 'function',
    queryFn: () =>
      valueOf(
        bridge.listConversationLocalDispatches({
          projectId,
          conversationId
        })
      ),
    refetchInterval: (q) => {
      const items = q.state.data?.items ?? []
      const hasActive = items.some((d) =>
        [
          'queued',
          'claimed',
          'starting',
          'running',
          'awaiting-approval',
          'awaiting-input',
          'recovery-pending',
          'revoking',
          'cancelling'
        ].includes(d.status)
      )
      return hasActive ? 3000 : 10000
    }
  })

  const pairedHosts = useDeviceExecutionHosts(
    bridge,
    projectId,
    Boolean(!plan && supported && localExecMode !== 'off'),
    { expectedSubject: subject, apiOrigin }
  )
  const pairedDeviceHost = pairedHosts.data?.[0] ?? null
  const readyRepoIds = pairedDeviceHost?.capabilities?.readyRepositoryIds ?? []

  const localExecutionGrant: LocalExecutionGrant | undefined =
    !plan &&
    supported &&
    localExecMode !== 'off' &&
    pairedDeviceHost &&
    pairedDeviceHost.capabilities?.dispatchProtocolV2 === true &&
    readyRepoIds.length > 0
      ? {
          mode: localExecMode,
          hostId: pairedDeviceHost.id,
          preferredAgent: 'auto',
          allowedRepositoryIds: readyRepoIds
        }
      : undefined

  // Losing a computer or capability must not turn an explicit local request into a cloud message.
  const localExecutionBlocked = !plan && localExecMode !== 'off' && !localExecutionGrant
  function executionProblem() {
    if (!localExecutionBlocked) {
      return null
    }
    if (!supported) {
      return t(
        'home.workspaceDeviceCliUnavailable',
        'This workspace service cannot run a local agent on the selected computer.'
      )
    }
    if (pairedHosts.isPending) {
      return t(
        'projectAssistant.localExecPreparing',
        'Connecting to your paired computer — local execution is not ready yet.'
      )
    }
    if (pairedHosts.problem) {
      return pairedHosts.problem
    }
    if (!pairedDeviceHost) {
      return t('home.workspaceDeviceOffline', 'Reconnect this computer to run a local agent.')
    }
    if (!pairedDeviceHost.capabilities?.dispatchProtocolV2) {
      return t(
        'projectAssistant.localExecLegacyCliGate',
        'Open Orca Desktop on this computer to run local tasks.'
      )
    }
    return t(
      'projectAssistant.localExecConfirmRepoHint',
      'Confirm a local repository on your paired computer to enable local runs.'
    )
  }

  const dispatches: LocalDispatchRecord[] = dispatchesQuery.data?.items ?? []
  return {
    supported,
    localExecMode,
    setLocalExecMode,
    dispatches,
    localExecutionGrant,
    localExecutionProblem: executionProblem(),
    localExecutionBlocked
  }
}
