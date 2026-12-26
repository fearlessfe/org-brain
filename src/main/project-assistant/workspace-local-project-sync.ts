import { desktopFolderScope, manageProjectFolder } from './project-folder'
import path from 'node:path'
import { WorkspaceRepositoryItemsSchema } from '@orca-cloud/project-assistant-contract'
import type {
  CloudProjectLinkMode,
  LocalSyncBridge
} from '../../shared/project-assistant-local-sync'
import type { ProjectMember } from '../../shared/project/project-types'
import {
  buildExistingProjectLinkPreview,
  buildSyncState
} from './workspace-local-project-sync-projection'
import {
  linkExistingLocalProjectBinding,
  readConfirmedReadyRepositories,
  updateBoundRepositoryFlag
} from './workspace-local-project-sync-ready'
import { reenableDesktopWorkspaceExecutionHost } from './desktop-execution-host-registry'
import {
  ensureMemberForRepo,
  reconcileCloudProjectSync
} from './workspace-local-project-sync-reconcile'
import {
  createLocalSyncBindingPersistence,
  normalizeApiOrigin,
  projectScopeKey,
  syncedProjectIdsForAccount,
  type ActiveWorkspaceAccount,
  type LocalProjectStoreAdapter,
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
  localRepoId?: string
  hooksTrusted?: boolean
  linkMode?: CloudProjectLinkMode
}

export type WorkspaceLocalProjectSync = Omit<
  LocalSyncBridge,
  'getHostStatus' | 'manageRepositories'
> & {
  getReadyRepositories(scope: WorkspaceProjectScope): Promise<ReadyWorkspaceRepository[]>
  listSyncedProjectIds(): Promise<string[]>
}

export function createWorkspaceLocalProjectSync(input: {
  userDataPath: string
  store: LocalProjectStoreAdapter
  projectFolder?: (
    account: ActiveWorkspaceAccount,
    projectId: string,
    projectName?: string
  ) => Promise<string>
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
    async projectFolder({ projectId, projectName, expectedSubject, change }) {
      const account = await requireAccount()
      if (account.subject !== expectedSubject) {
        throw new Error('Sign in with the same project account.')
      }
      return manageProjectFolder(
        { projectId, projectName, scope: desktopFolderScope(account) },
        change
      )
    },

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
        return {
          ...(await buildSyncState(input.store, cloudProjectId, persisted.projects[key])),
          projectFolder: await input.projectFolder?.(account, cloudProjectId)
        }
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
        const projectFolder = await input.projectFolder?.(account, cloudProjectId, cloudProjectName)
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
        return { ...(await buildSyncState(input.store, cloudProjectId, binding)), projectFolder }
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
      return await linkExistingLocalProjectBinding({
        persistence,
        store: input.store,
        account: await requireAccount(),
        cloudProjectId,
        localProjectId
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
          explicitlyUnbound: false,
          confirmedByUser: true,
          ...(repoBinding.localRepoId === repo.id && repoBinding.hooksTrusted !== undefined
            ? { hooksTrusted: repoBinding.hooksTrusted }
            : { hooksTrusted: false })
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
          explicitlyUnbound: true,
          confirmedByUser: false,
          hooksTrusted: false
        }
        await persistence.write(persisted)
        return buildSyncState(input.store, cloudProjectId, binding)
      })
    },

    async confirmRepository({ cloudProjectId, cloudRepositoryId }) {
      return await updateBoundRepositoryFlag({
        persistence,
        store: input.store,
        account: await requireAccount(),
        cloudProjectId,
        cloudRepositoryId,
        patch: { confirmedByUser: true }
      })
    },

    async trustRepositoryHooks({ cloudProjectId, cloudRepositoryId, trusted }) {
      return await updateBoundRepositoryFlag({
        persistence,
        store: input.store,
        account: await requireAccount(),
        cloudProjectId,
        cloudRepositoryId,
        patch: { hooksTrusted: trusted }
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

    resolveDispatchTarget: async () => null,

    getReadyRepositories: (scope) => readConfirmedReadyRepositories(persistence, input.store, scope)
  }
}
