import { useQuery } from '@tanstack/react-query'
import type { ProjectAssistantBridge, ProjectId } from '@orca-cloud/project-assistant-contract'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useCalmConnectionState } from '../transport/connection/calm-connection-state'
import { useLastConnectedAt } from '../transport/connection/client-context-connection-metrics'
import { useHostClient } from '../transport/connection/host-client-hooks'
import {
  WorkspaceDeviceAccountError,
  resolveDeviceExecutionHosts
} from './device-execution-host-resolver'
import { resolveWorkspaceApiOrigin } from './workspace-api-origin'

export { WorkspaceDeviceAccountError, resolveDeviceExecutionHosts }

export type UseDeviceExecutionHostsOptions = {
  expectedSubject: string
  apiOrigin?: string
}

export function workspaceWorkerLabel(
  host: { id: string; label: string },
  hosts: readonly { label: string }[]
) {
  return hosts.filter((h) => h.label === host.label).length > 1
    ? `${host.label} · ${host.id}`
    : host.label
}

export function useDeviceExecutionHosts(
  bridge: ProjectAssistantBridge,
  projectId: ProjectId,
  pairedHostId: string,
  enabled = true,
  options: UseDeviceExecutionHostsOptions
) {
  const t = useMobileTranslation()
  const { client, state } = useHostClient(pairedHostId)
  const lastConnectedAt = useLastConnectedAt(pairedHostId)
  const presentedState = useCalmConnectionState(state, lastConnectedAt)
  const connected = client !== null && state === 'connected'
  const connecting =
    !connected &&
    (presentedState === 'connected' ||
      (lastConnectedAt === null && (state === 'connecting' || state === 'handshaking')))
  const offline = !connected && !connecting
  const { expectedSubject } = options
  const apiOrigin = options.apiOrigin ?? resolveWorkspaceApiOrigin() ?? undefined
  const query = useQuery({
    queryKey: [
      'device-execution-hosts',
      pairedHostId,
      projectId,
      expectedSubject,
      apiOrigin ?? null
    ],
    enabled: enabled && connected,
    retry: (failureCount, error) =>
      !(error instanceof WorkspaceDeviceAccountError) && failureCount < 1,
    queryFn: async () => {
      if (!client) {
        throw new Error(
          t('home.workspaceDeviceOffline', 'Reconnect this computer to run a local agent.')
        )
      }
      return await resolveDeviceExecutionHosts({
        client,
        bridge,
        projectId,
        expectedSubject,
        apiOrigin,
        t
      })
    },
    refetchInterval: 10000
  })
  const offlineProblem = !offline
    ? undefined
    : state === 'auth-failed'
      ? t('home.workspaceDevicePairAgain', 'Pair this computer again to run a local agent.')
      : t('home.workspaceDeviceOffline', 'Reconnect this computer to run a local agent.')
  return {
    ...query,
    isPending: !offline && (connecting || query.isPending),
    data: !offline && !query.error ? query.data : undefined,
    offlineProblem,
    problem: offlineProblem ?? query.error?.message
  }
}
