import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { canonicalCloneKey } from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host/execution-host'
import { isLocalFilesystemRemote } from '../../shared/git/remotes/git-remote-identity'
import { CloudProjectLinkModeSchema } from '../../shared/project-assistant-local-sync'
import type {
  Project,
  ProjectCreateArgs,
  ProjectHostSetup,
  ProjectUpdateArgs
} from '../../shared/project/project-types'
import type { Repo } from '../../shared/repository/repo-types'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { inCredentialFileOrder, stageCredentialFile } from '../credentials/credential-file-io'
import type { Store } from '../persistence/loading-store/store'
import { runTaskFolderGit } from '../runtime/workspaces/task-folder/task-folder-git'

export type ActiveWorkspaceAccount = {
  apiOrigin: string
  subject: string
}

export type WorkspaceProjectScope = {
  apiOrigin: string
  subject: string
  cloudProjectId: string
}

export type LocalProjectStoreAdapter = {
  getProjects(): readonly Project[]
  getProject(id: string): Project | undefined
  createProject(args: ProjectCreateArgs): Project
  updateProject(id: string, updates: ProjectUpdateArgs['updates']): Project | null
  getRepos(): readonly Repo[]
  getRepo(id: string): Repo | undefined
  getProjectHostSetups(): readonly ProjectHostSetup[]
  readRepoRemoteUrl(repo: Repo): Promise<string | null>
  pathExists(targetPath: string): Promise<boolean>
  repoHasHooks?(repo: Repo): Promise<boolean>
}

export const PersistedRepoBindingSchema = lazyZodSchema(() =>
  z
    .object({
      cloudRepositoryId: z.string().uuid(),
      localMemberId: z.string().min(1).max(256).nullable(),
      localRepoId: z.string().min(1).max(256).nullable(),
      origin: z.literal('cloud-managed'),
      repositoryUrl: z.string().min(1).max(2048),
      canonicalCloneKey: z.string().min(1).max(8192),
      name: z.string().min(1).max(120).optional(),
      defaultBranch: z.string().min(1).max(200).optional(),
      description: z.string().max(1000).optional(),
      createdBySync: z.boolean().optional(),
      explicitlyUnbound: z.boolean().optional(),
      confirmedByUser: z.boolean().optional(),
      hooksTrusted: z.boolean().optional()
    })
    .strict()
)
export type PersistedRepoBinding = z.infer<typeof PersistedRepoBindingSchema>

export const PersistedProjectBindingSchema = lazyZodSchema(() =>
  z
    .object({
      apiOrigin: z.string().min(1).max(512),
      subject: z.string().min(1).max(256),
      cloudProjectId: z.string().uuid(),
      localProjectId: z.string().min(1).max(256),
      linkMode: CloudProjectLinkModeSchema,
      customLocalName: z.boolean(),
      lastSyncedCloudName: z.string().max(256).optional(),
      repositories: z.record(z.string().uuid(), PersistedRepoBindingSchema)
    })
    .strict()
)
export type PersistedProjectBinding = z.infer<typeof PersistedProjectBindingSchema>

export const PersistedLocalSyncStoreSchema = lazyZodSchema(() =>
  z
    .object({
      version: z.literal(1),
      projects: z.record(z.string(), PersistedProjectBindingSchema)
    })
    .strict()
)
export type PersistedLocalSyncStore = z.infer<typeof PersistedLocalSyncStoreSchema>

export function normalizeApiOrigin(origin: string): string {
  const trimmed = origin.trim()
  try {
    return new URL(trimmed).origin.toLowerCase()
  } catch {
    return trimmed.replace(/\/+$/, '').toLowerCase()
  }
}

export function safeCanonicalCloneKey(url: string | null | undefined): string | null {
  const trimmed = url?.trim()
  if (!trimmed || isLocalFilesystemRemote(trimmed)) {
    return null
  }
  try {
    return canonicalCloneKey(trimmed)
  } catch {
    return null
  }
}

export function projectScopeKey(scope: WorkspaceProjectScope): string {
  return JSON.stringify([normalizeApiOrigin(scope.apiOrigin), scope.subject, scope.cloudProjectId])
}

export function syncedProjectIdsForAccount(
  persisted: PersistedLocalSyncStore,
  account: ActiveWorkspaceAccount
): string[] {
  const apiOrigin = normalizeApiOrigin(account.apiOrigin)
  return Object.values(persisted.projects)
    .filter((b) => normalizeApiOrigin(b.apiOrigin) === apiOrigin && b.subject === account.subject)
    .map((b) => b.cloudProjectId)
}

// Two cloud projects syncing into one local project would rename and prune each other's members.
export function assertLocalProjectUnclaimed(
  persisted: PersistedLocalSyncStore,
  scopeKey: string,
  localProjectId: string
): void {
  for (const [key, binding] of Object.entries(persisted.projects)) {
    if (key !== scopeKey && binding.localProjectId === localProjectId) {
      throw new Error('This local project is already linked to another cloud project')
    }
  }
}

export function hasConfiguredHookScripts(
  hookSettings: Repo['hookSettings'] | ProjectHostSetup['hookSettings']
): boolean {
  return Boolean(hookSettings?.scripts.setup.trim() || hookSettings?.scripts.archive.trim())
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await stat(targetPath)
    return true
  } catch {
    return false
  }
}

export function createOrcaStoreLocalProjectAdapter(
  getStore: () => Store | null
): LocalProjectStoreAdapter {
  const isLocalRepo = (repo: Repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
  return {
    getProjects: () => getStore()?.getProjects() ?? [],
    getProject: (id) =>
      getStore()
        ?.getProjects()
        .find((project) => project.id === id),
    createProject(args) {
      const store = getStore()
      if (!store) {
        throw new Error('Local project store is unavailable')
      }
      return store.createProject(args)
    },
    updateProject(id, updates) {
      const store = getStore()
      if (!store) {
        throw new Error('Local project store is unavailable')
      }
      return store.updateProject(id, updates)
    },
    getRepos: () => (getStore()?.getRepos() ?? []).filter(isLocalRepo),
    getRepo(id) {
      const repo = getStore()?.getRepo(id)
      return repo && isLocalRepo(repo) ? repo : undefined
    },
    getProjectHostSetups: () => getStore()?.getProjectHostSetups() ?? [],
    async readRepoRemoteUrl(repo) {
      if (repo.kind === 'folder') {
        return null
      }
      const probed = (
        await runTaskFolderGit(repo.path, ['config', '--get', 'remote.origin.url']).catch(() => '')
      ).trim()
      return probed || repo.gitRemoteIdentity?.remoteUrl?.trim() || null
    },
    pathExists: fileExists,
    async repoHasHooks(repo) {
      if (hasConfiguredHookScripts(repo.hookSettings)) {
        return true
      }
      return (
        (await fileExists(path.join(repo.path, 'orca.yaml'))) ||
        (await fileExists(path.join(repo.path, '.orca', 'orca.yaml')))
      )
    }
  }
}

export function createLocalSyncBindingPersistence(filePath: string) {
  return {
    serialized<T>(run: () => Promise<T>): Promise<T> {
      return inCredentialFileOrder(filePath, run)
    },
    async read(): Promise<PersistedLocalSyncStore> {
      let raw: string
      try {
        raw = await readFile(filePath, 'utf8')
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
          return { version: 1, projects: {} }
        }
        throw error
      }
      const parsed = PersistedLocalSyncStoreSchema.safeParse(JSON.parse(raw))
      return parsed.success ? parsed.data : { version: 1, projects: {} }
    },
    async write(data: PersistedLocalSyncStore): Promise<void> {
      const validated = PersistedLocalSyncStoreSchema.parse(data)
      await stageCredentialFile(filePath, JSON.stringify(validated, null, 2), {
        createDirectory: true,
        durable: true
      })
    }
  }
}
