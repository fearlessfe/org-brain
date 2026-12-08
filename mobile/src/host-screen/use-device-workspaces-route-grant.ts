// Native routes directly to /workspaces/[hostId] without a web-shell handoff.
export function useDeviceWorkspacesRouteGrant(): boolean {
  return true
}
