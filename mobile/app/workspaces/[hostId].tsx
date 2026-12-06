import { useLocalSearchParams } from 'expo-router'
import { WorkspaceScreen } from '../../src/workspaces/WorkspaceScreen'

export default function DeviceWorkspacesRoute() {
  const { hostId } = useLocalSearchParams<{ hostId: string }>()
  return <WorkspaceScreen key={hostId} pairedHostId={hostId} />
}
