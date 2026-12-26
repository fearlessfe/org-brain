import type { ProjectAssistantBridge } from '@orca-cloud/project-assistant-contract'
import type { LocalSyncBridge } from '../../shared/project-assistant-local-sync'
import type { DesktopExecutionHost } from '../project-assistant/desktop-execution-host'
import { setPairedRepositoriesResolver } from '../project-assistant/desktop-execution-host-registry'
import type { WorkspaceLocalProjectSync } from '../project-assistant/workspace-local-project-sync'
import { mainProcessState } from './main-process-state'

export function connectDesktopRepositories(
  localProjectSync: WorkspaceLocalProjectSync,
  host: DesktopExecutionHost,
  bridge: ProjectAssistantBridge
): LocalSyncBridge {
  const desktopSync: LocalSyncBridge = {
    async manageRepositories(params) {
      const runtime = mainProcessState.core.runtime
      if (!runtime) {
        return { kind: 'error', code: 'unavailable' }
      }
      const { managePairedRepositories } =
        await import('../project-assistant/paired-workspace-repositories')
      return managePairedRepositories(params, runtime, bridge, desktopSync, 'desktop')
    },
    ...localProjectSync,
    async syncProject(arg) {
      const state = await localProjectSync.syncProject(arg)
      void host.ensureHostForProject(arg.cloudProjectId)
      host.notifyRepositoriesChanged(arg.cloudProjectId)
      return state
    },
    async linkExistingProject(arg) {
      const state = await localProjectSync.linkExistingProject(arg)
      host.notifyRepositoriesChanged(arg.cloudProjectId)
      return state
    },
    async bindRepository(arg) {
      const state = await localProjectSync.bindRepository(arg)
      host.notifyRepositoriesChanged(arg.cloudProjectId)
      return state
    },
    async unbindRepository(arg) {
      const state = await localProjectSync.unbindRepository(arg)
      host.notifyRepositoriesChanged(arg.cloudProjectId)
      return state
    },
    async confirmRepository(arg) {
      const state = await localProjectSync.confirmRepository(arg)
      host.notifyRepositoriesChanged(arg.cloudProjectId)
      return state
    },
    async trustRepositoryHooks(arg) {
      const state = await localProjectSync.trustRepositoryHooks(arg)
      host.notifyRepositoriesChanged(arg.cloudProjectId)
      return state
    },
    getHostStatus: ({ cloudProjectId }) => host.getHostStatus(cloudProjectId),
    resolveDispatchTarget: (arg) => host.resolveDispatchTarget(arg)
  }
  setPairedRepositoriesResolver(async (params, runtime) => {
    const { managePairedRepositories } =
      await import('../project-assistant/paired-workspace-repositories')
    return managePairedRepositories(params, runtime, bridge, desktopSync)
  })
  return desktopSync
}
