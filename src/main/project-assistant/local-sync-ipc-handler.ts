import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { PROJECT_ASSISTANT_IPC } from '../../shared/project-assistant-ipc'
import {
  LocalSyncOperationSchemas,
  type LocalSyncBridge
} from '../../shared/project-assistant-local-sync'

function invokeLocalSync(
  localSync: LocalSyncBridge,
  name: unknown,
  raw: unknown
): Promise<unknown> {
  const s = LocalSyncOperationSchemas
  switch (name) {
    case 'projectFolder':
      return localSync.projectFolder(s.projectFolder.input.parse(raw))
    case 'manageRepositories':
      return localSync.manageRepositories(s.manageRepositories.input.parse(raw))
    case 'getState':
      return localSync.getState(s.getState.input.parse(raw))
    case 'syncProject':
      return localSync.syncProject(s.syncProject.input.parse(raw))
    case 'previewExistingProjectLink':
      return localSync.previewExistingProjectLink(s.previewExistingProjectLink.input.parse(raw))
    case 'linkExistingProject':
      return localSync.linkExistingProject(s.linkExistingProject.input.parse(raw))
    case 'bindRepository':
      return localSync.bindRepository(s.bindRepository.input.parse(raw))
    case 'unbindRepository':
      return localSync.unbindRepository(s.unbindRepository.input.parse(raw))
    case 'confirmRepository':
      return localSync.confirmRepository(s.confirmRepository.input.parse(raw))
    case 'trustRepositoryHooks':
      return localSync.trustRepositoryHooks(s.trustRepositoryHooks.input.parse(raw))
    case 'getHostStatus':
      return localSync.getHostStatus(s.getHostStatus.input.parse(raw))
    case 'reenableHost':
      return localSync.reenableHost(s.reenableHost.input.parse(raw))
    case 'resolveDispatchTarget':
      return localSync.resolveDispatchTarget(s.resolveDispatchTarget.input.parse(raw))
    default:
      throw new Error('Unknown project assistant local sync operation')
  }
}

export function registerLocalSyncIpcHandler(input: {
  ipcMain: Pick<IpcMain, 'handle' | 'removeHandler'>
  localSync: LocalSyncBridge | null | undefined
  permitted(event: IpcMainInvokeEvent): boolean
}): () => void {
  input.ipcMain.handle(
    PROJECT_ASSISTANT_IPC.localSync,
    async (event, name: unknown, raw: unknown) => {
      if (!input.permitted(event)) {
        throw new Error('Unauthorized project assistant local sync sender')
      }
      if (!input.localSync) {
        throw new Error('Project assistant local sync is not available')
      }
      return await invokeLocalSync(input.localSync, name, raw)
    }
  )
  return () => {
    input.ipcMain.removeHandler(PROJECT_ASSISTANT_IPC.localSync)
  }
}
