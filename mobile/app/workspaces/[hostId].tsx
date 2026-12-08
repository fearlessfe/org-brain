import { useLocalSearchParams } from 'expo-router'
import { firstParam } from '../../src/navigation/route-param-reader'
import { WorkspaceScreen } from '../../src/workspaces/WorkspaceScreen'

export default function DeviceWorkspacesRoute() {
  const params = useLocalSearchParams<{ hostId?: string | string[] }>()
  const hostId = firstParam(params.hostId)
  return <WorkspaceScreen key={hostId} pairedHostId={hostId || undefined} />
}
