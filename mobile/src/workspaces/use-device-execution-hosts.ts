import { useQuery } from '@tanstack/react-query'
import type { ProjectAssistantBridge, ProjectId } from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useHostClient } from '../transport/connection/host-client-hooks'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import { isMobileMethodUnavailableError } from '../transport/rpc/mobile-method-unavailable'

const registrations = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'pairing.project-worker-ids',
    method: 'pairing.projectWorkerIds',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('registrations', z.object({ workerIds: z.array(z.string().uuid()) }))
  })
)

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
  enabled = true
) {
  const t = useMobileTranslation()
  const { client, state } = useHostClient(pairedHostId)
  const connected = client !== null && state === 'connected'
  const query = useQuery({
    queryKey: ['device-execution-hosts', pairedHostId, projectId],
    enabled: enabled && connected,
    queryFn: async () => {
      if (!client) {
        throw new Error(
          t('home.workspaceDeviceOffline', 'Reconnect this computer to run a local agent.')
        )
      }
      const reply = await registrations.request(client, undefined, { failWhenDisconnected: true })
      if (!reply.ok && isMobileMethodUnavailableError(reply.error.code, reply.error.message)) {
        throw new Error(
          t(
            'home.workspaceDeviceUpdate',
            'Update Orca on this computer to run its workspace agents.'
          )
        )
      }
      const { workerIds } = registrations.interpret(reply)
      if (!workerIds.length) {
        return []
      }
      const result = await bridge.listExecutionHosts({
        projectId,
        workerIds,
        includeCapabilities: true,
        includeRework: true
      })
      if (result.kind === 'error' && result.error.code === 'invalid-input') {
        throw new Error(
          t(
            'home.workspaceDeviceCliUnavailable',
            'This workspace service cannot run a local agent on the selected computer.'
          )
        )
      }
      if (result.kind === 'error') {
        throw new Error(result.error.message)
      }
      return result.value.hosts
    },
    refetchInterval: 10000
  })
  return {
    ...query,
    data: connected && !query.error ? query.data : undefined,
    problem: !connected
      ? t('home.workspaceDeviceOffline', 'Reconnect this computer to run a local agent.')
      : query.error?.message
  }
}
