import { BRIDGE_DEVICE_WORKSPACES_ROUTE_GRANT } from '../mobile-web-shell/bridge/protocol/bridge-frame-fields'
import { usePageBridgeClientIfPresent } from '../transport/connection/client-context.web'

export function useDeviceWorkspacesRouteGrant(): boolean {
  const client = usePageBridgeClientIfPresent()
  return (
    client?.getShellSession()?.grants.native.includes(BRIDGE_DEVICE_WORKSPACES_ROUTE_GRANT) === true
  )
}
