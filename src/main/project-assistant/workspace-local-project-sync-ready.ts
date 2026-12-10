import type { ProjectLocalSyncState } from '../../shared/project-assistant-local-sync'
import { buildSyncState, evaluateRepoBinding } from './workspace-local-project-sync-projection'
import {
  assertLocalProjectUnclaimed,
  projectScopeKey,
  type ActiveWorkspaceAccount,
  type createLocalSyncBindingPersistence,
  type LocalProjectStoreAdapter,
  type PersistedProjectBinding,
  type PersistedRepoBinding,
  type WorkspaceProjectScope
} from './workspace-local-project-sync-store'
import type { ReadyWorkspaceRepository } from './workspace-local-project-sync'

type LocalSyncPersistence = ReturnType<typeof createLocalSyncBindingPersistence>

export async function linkExistingLocalProjectBinding(input: {
  persistence: LocalSyncPersistence
  store: LocalProjectStoreAdapter
  account: ActiveWorkspaceAccount
  cloudProjectId: string
  localProjectId: string
}): Promise<ProjectLocalSyncState> {
  return await input.persistence.serialized(async () => {
    const target = input.store.getProject(input.localProjectId)
    if (!target) {
      throw new Error(`Local project not found: ${input.localProjectId}`)
    }
    const persisted = await input.persistence.read()
    const key = projectScopeKey({
      apiOrigin: input.account.apiOrigin,
      subject: input.account.subject,
      cloudProjectId: input.cloudProjectId
    })
    const existing = persisted.projects[key]
    assertLocalProjectUnclaimed(persisted, key, target.id)
    const targetMembers = target.members ?? []
    const updatedRepositories: Record<string, PersistedRepoBinding> = {}
    for (const [repoId, repoBinding] of Object.entries(existing?.repositories ?? {})) {
      let localMemberId: string | null = null
      if (repoBinding.localRepoId) {
        const existingMember = targetMembers.find((m) => m.repoId === repoBinding.localRepoId)
        localMemberId =
          existingMember?.id ??
          (!target.members && target.sourceRepoIds.includes(repoBinding.localRepoId)
            ? repoBinding.localRepoId
            : null)
      }
      updatedRepositories[repoId] = {
        ...repoBinding,
        localMemberId,
        createdBySync: false,
        confirmedByUser: true
      }
    }
    const nextBinding: PersistedProjectBinding = {
      apiOrigin: input.account.apiOrigin,
      subject: input.account.subject,
      cloudProjectId: input.cloudProjectId,
      localProjectId: target.id,
      linkMode: 'user-linked',
      customLocalName: true,
      ...(existing?.lastSyncedCloudName
        ? { lastSyncedCloudName: existing.lastSyncedCloudName }
        : {}),
      repositories: updatedRepositories
    }
    persisted.projects[key] = nextBinding
    await input.persistence.write(persisted)
    return await buildSyncState(input.store, input.cloudProjectId, nextBinding)
  })
}

export async function updateBoundRepositoryFlag(input: {
  persistence: LocalSyncPersistence
  store: LocalProjectStoreAdapter
  account: ActiveWorkspaceAccount
  cloudProjectId: string
  cloudRepositoryId: string
  patch: Partial<Pick<PersistedRepoBinding, 'confirmedByUser' | 'hooksTrusted'>>
}): Promise<ProjectLocalSyncState> {
  return await input.persistence.serialized(async () => {
    const persisted = await input.persistence.read()
    const key = projectScopeKey({
      apiOrigin: input.account.apiOrigin,
      subject: input.account.subject,
      cloudProjectId: input.cloudProjectId
    })
    const binding = persisted.projects[key]
    if (!binding) {
      throw new Error(`Cloud project has not been synced locally: ${input.cloudProjectId}`)
    }
    const repoBinding = binding.repositories[input.cloudRepositoryId]
    if (!repoBinding || !repoBinding.localRepoId) {
      throw new Error(`Cloud repository is not bound locally: ${input.cloudRepositoryId}`)
    }
    binding.repositories[input.cloudRepositoryId] = {
      ...repoBinding,
      ...input.patch
    }
    await input.persistence.write(persisted)
    return await buildSyncState(input.store, input.cloudProjectId, binding)
  })
}

export async function readConfirmedReadyRepositories(
  persistence: LocalSyncPersistence,
  store: LocalProjectStoreAdapter,
  scope: WorkspaceProjectScope
): Promise<ReadyWorkspaceRepository[]> {
  return await persistence.serialized(async () => {
    const persisted = await persistence.read()
    const binding = persisted.projects[projectScopeKey(scope)]
    if (!binding || !store.getProject(binding.localProjectId)) {
      return []
    }
    const evaluated = await Promise.all(
      Object.values(binding.repositories).map((entry) =>
        evaluateRepoBinding(store, entry, binding.linkMode)
      )
    )
    return evaluated
      .filter(
        (entry): entry is typeof entry & { localPath: string; localRepoId: string } =>
          entry.status === 'ready' && entry.localPath !== null && entry.localRepoId !== null
      )
      .map((entry) => ({
        cloudRepositoryId: entry.cloudRepositoryId,
        localRepoId: entry.localRepoId,
        localPath: entry.localPath,
        hooksTrusted: binding.linkMode === 'user-linked' || Boolean(entry.hooksTrusted),
        linkMode: binding.linkMode
      }))
  })
}
