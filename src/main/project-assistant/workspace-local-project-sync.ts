import path from 'node:path'
import { WorkspaceRepositoryItemsSchema } from '@orca-cloud/project-assistant-contract'
import type { LocalSyncBridge } from '../../shared/project-assistant-local-sync'
import type { ProjectMember } from '../../shared/project/project-types'
import {
  buildExistingProjectLinkPreview,
  buildSyncState,
  evaluateRepoBinding
} from './workspace-local-project-sync-projection'
import { reenableDesktopWorkspaceExecutionHost } from './desktop-execution-host-registry'
import {
  ensureMemberForRepo,
  reconcileCloudProjectSync
} from './workspace-local-project-sync-reconcile'
import {
  assertLocalProjectUnclaimed,
  createLocalSyncBindingPersistence,
  normalizeApiOrigin,
  projectScopeKey,
  syncedProjectIdsForAccount,
  type ActiveWorkspaceAccount,
  type LocalProjectStoreAdapter,
  type PersistedProjectBinding,
  type PersistedRepoBinding,
  type WorkspaceProjectScope
} from './workspace-local-project-sync-store'

export {
  createOrcaStoreLocalProjectAdapter,
  normalizeApiOrigin,
  projectScopeKey,
  safeCanonicalCloneKey,
  type ActiveWorkspaceAccount,
  type LocalProjectStoreAdapter,
  type WorkspaceProjectScope
} from './workspace-local-project-sync-store'

export type ReadyWorkspaceRepository = {
  cloudRepositoryId: string
  localPath: string
}

export type WorkspaceLocalProjectSync = Omit<LocalSyncBridge, 'getHostStatus'> & {
  getReadyRepositories(scope: WorkspaceProjectScope): Promise<ReadyWorkspaceRepository[]>
  listSyncedProjectIds(): Promise<string[]>
}

export function createWorkspaceLocalProjectSync(input: {
  userDataPath: string
  store: LocalProjectStoreAdapter
  getActiveAccount(): Promise<ActiveWorkspaceAccount | null>
}): WorkspaceLocalProjectSync {
  const filePath = path.join(input.userDataPath, 'project-assistant', 'local-project-sync.json')
  const persistence = createLocalSyncBindingPersistence(filePath)

  async function requireAccount(): Promise<ActiveWorkspaceAccount> {
    const account = await input.getActiveAccount()
    if (!account) {
      throw new Error('Sign in to the project assistant to sync local projects')
    }
    return {
      apiOrigin: normalizeApiOrigin(account.apiOrigin),
      subject: account.subject
    }
  }

  return {
    async getState({ cloudProjectId }) {
      const account = await input.getActiveAccount()
      if (!account) {
        return buildSyncState(input.store, cloudProjectId, undefined)
      }
      return persistence.serialized(async () => {
        const persisted = await persistence.read()
        const key = projectScopeKey({
          apiOrigin: account.apiOrigin,
          subject: account.subject,
          cloudProjectId
        })
        return buildSyncState(input.store, cloudProjectId, persisted.projects[key])
      })
    },

    async syncProject({ cloudProjectId, cloudProjectName, items }) {
      const account = await requireAccount()
      return persistence.serialized(async () => {
        const persisted = await persistence.read()
        const scopeKey = projectScopeKey({
          apiOrigin: account.apiOrigin,
          subject: account.subject,
          cloudProjectId
        })
        const validatedItems = WorkspaceRepositoryItemsSchema.parse(items)
        const binding = await reconcileCloudProjectSync({
          store: input.store,
          persisted,
          scopeKey,
          account,
          cloudProjectId,
          cloudProjectName,
          items: validatedItems
        })
        await persistence.write(persisted)
        return buildSyncState(input.store, cloudProjectId, binding)
      })
    },

    previewExistingProjectLink({ localProjectId }) {
      return buildExistingProjectLinkPreview(input.store, localProjectId)
    },

    async linkExistingProject({ cloudProjectId, localProjectId, confirmTrustTransfer }) {
      if (confirmTrustTransfer !== true) {
        throw new Error(
          'Explicit trust transfer confirmation is required to link an existing local project'
        )
      }
      const account = await requireAccount()
      return persistence.serialized(async () => {
        const target = input.store.getProject(localProjectId)
        if (!target) {
          throw new Error(`Local project not found: ${localProjectId}`)
        }
        const persisted = await persistence.read()
        const key = projectScopeKey({
          apiOrigin: account.apiOrigin,
          subject: account.subject,
          cloudProjectId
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
            createdBySync: false
          }
        }

        const nextBinding: PersistedProjectBinding = {
          apiOrigin: account.apiOrigin,
          subject: account.subject,
          cloudProjectId,
          localProjectId: target.id,
          linkMode: 'user-linked',
          customLocalName: true,
          ...(existing?.lastSyncedCloudName
            ? { lastSyncedCloudName: existing.lastSyncedCloudName }
            : {}),
          repositories: updatedRepositories
        }
        persisted.projects[key] = nextBinding
        await persistence.write(persisted)
        return buildSyncState(input.store, cloudProjectId, nextBinding)
      })
    },

    async bindRepository({ cloudProjectId, cloudRepositoryId, localRepoId }) {
      const account = await requireAccount()
      return persistence.serialized(async () => {
        const repo = input.store.getRepo(localRepoId)
        if (!repo) {
          throw new Error(`Local repository not found: ${localRepoId}`)
        }
        const persisted = await persistence.read()
        const key = projectScopeKey({
          apiOrigin: account.apiOrigin,
          subject: account.subject,
          cloudProjectId
        })
        const binding = persisted.projects[key]
        if (!binding) {
          throw new Error(`Cloud project has not been synced locally: ${cloudProjectId}`)
        }
        const repoBinding = binding.repositories[cloudRepositoryId]
        if (!repoBinding) {
          throw new Error(`Cloud repository not found in local sync state: ${cloudRepositoryId}`)
        }
        const localProject = input.store.getProject(binding.localProjectId)
        if (!localProject) {
          throw new Error(`Local project not found: ${binding.localProjectId}`)
        }
        const nextMembers: ProjectMember[] = [...(localProject.members ?? [])]
        let mutated = false
        if (
          repoBinding.createdBySync &&
          repoBinding.localMemberId &&
          repoBinding.localRepoId !== repo.id &&
          nextMembers.some((m) => m.repoId === repo.id)
        ) {
          const oldIndex = nextMembers.findIndex((m) => m.id === repoBinding.localMemberId)
          if (oldIndex !== -1) {
            nextMembers.splice(oldIndex, 1)
            mutated = true
          }
        }
        const attached = ensureMemberForRepo(
          nextMembers,
          repo,
          repoBinding.localMemberId,
          {
            name: repoBinding.name,
            defaultBranch: repoBinding.defaultBranch,
            description: repoBinding.description
          },
          binding.linkMode === 'cloud-managed'
        )
        if (mutated || attached.mutated) {
          input.store.updateProject(localProject.id, { members: nextMembers })
        }
        const preservedCreatedBySync =
          Boolean(repoBinding.createdBySync) && attached.memberId === repoBinding.localMemberId
        binding.repositories[cloudRepositoryId] = {
          ...repoBinding,
          localRepoId: repo.id,
          localMemberId: attached.memberId,
          createdBySync: preservedCreatedBySync || attached.createdBySync,
          explicitlyUnbound: false
        }
        await persistence.write(persisted)
        return buildSyncState(input.store, cloudProjectId, binding)
      })
    },

    async unbindRepository({ cloudProjectId, cloudRepositoryId }) {
      const account = await requireAccount()
      return persistence.serialized(async () => {
        const persisted = await persistence.read()
        const key = projectScopeKey({
          apiOrigin: account.apiOrigin,
          subject: account.subject,
          cloudProjectId
        })
        const binding = persisted.projects[key]
        if (!binding) {
          throw new Error(`Cloud project has not been synced locally: ${cloudProjectId}`)
        }
        const repoBinding = binding.repositories[cloudRepositoryId]
        if (!repoBinding) {
          throw new Error(`Cloud repository not found in local sync state: ${cloudRepositoryId}`)
        }
        const localProject = input.store.getProject(binding.localProjectId)
        if (
          localProject &&
          binding.linkMode === 'cloud-managed' &&
          repoBinding.createdBySync &&
          repoBinding.localMemberId
        ) {
          const nextMembers = (localProject.members ?? []).filter(
            (m) => m.id !== repoBinding.localMemberId
          )
          input.store.updateProject(localProject.id, { members: nextMembers })
        }
        binding.repositories[cloudRepositoryId] = {
          ...repoBinding,
          localRepoId: null,
          localMemberId: null,
          createdBySync: false,
          explicitlyUnbound: true
        }
        await persistence.write(persisted)
        return buildSyncState(input.store, cloudProjectId, binding)
      })
    },

    async listSyncedProjectIds() {
      const account = await input.getActiveAccount()
      return account
        ? persistence.serialized(async () =>
            syncedProjectIdsForAccount(await persistence.read(), account)
          )
        : []
    },

    reenableHost: ({ cloudProjectId }) => reenableDesktopWorkspaceExecutionHost(cloudProjectId),

    async getReadyRepositories(scope) {
      return persistence.serialized(async () => {
        const persisted = await persistence.read()
        const binding = persisted.projects[projectScopeKey(scope)]
        if (!binding || !input.store.getProject(binding.localProjectId)) {
          return []
        }
        const evaluated = await Promise.all(
          Object.values(binding.repositories).map((entry) =>
            evaluateRepoBinding(input.store, entry)
          )
        )
        return evaluated
          .filter(
            (entry): entry is typeof entry & { localPath: string } =>
              entry.status === 'ready' && entry.localPath !== null
          )
          .map((entry) => ({
            cloudRepositoryId: entry.cloudRepositoryId,
            localPath: entry.localPath
          }))
      })
    }
  }
}
