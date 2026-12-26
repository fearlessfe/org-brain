import { PROJECT_ASSISTANT_IPC } from '../../shared/project-assistant-ipc'
import {
  LocalSyncOperationSchemas,
  type LocalSyncBridge,
  type LocalSyncOperation
} from '../../shared/project-assistant-local-sync'

type Parser<T> = { parse(value: unknown): T }

export function createProjectAssistantLocalSyncBridge(ipc: {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
}): LocalSyncBridge {
  function invoke<T>(
    name: LocalSyncOperation,
    schema: { input: Parser<unknown>; output: Parser<T> }
  ) {
    return async (raw: unknown): Promise<T> => {
      const input = schema.input.parse(raw)
      const response = await ipc.invoke(PROJECT_ASSISTANT_IPC.localSync, name, input)
      return schema.output.parse(response)
    }
  }
  const s = LocalSyncOperationSchemas
  return {
    projectFolder: invoke('projectFolder', s.projectFolder),
    manageRepositories: invoke('manageRepositories', s.manageRepositories),
    getState: invoke('getState', s.getState),
    syncProject: invoke('syncProject', s.syncProject),
    previewExistingProjectLink: invoke('previewExistingProjectLink', s.previewExistingProjectLink),
    linkExistingProject: invoke('linkExistingProject', s.linkExistingProject),
    bindRepository: invoke('bindRepository', s.bindRepository),
    unbindRepository: invoke('unbindRepository', s.unbindRepository),
    confirmRepository: invoke('confirmRepository', s.confirmRepository),
    trustRepositoryHooks: invoke('trustRepositoryHooks', s.trustRepositoryHooks),
    getHostStatus: invoke('getHostStatus', s.getHostStatus),
    reenableHost: invoke('reenableHost', s.reenableHost),
    resolveDispatchTarget: invoke('resolveDispatchTarget', s.resolveDispatchTarget)
  }
}
