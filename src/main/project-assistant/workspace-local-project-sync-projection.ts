import type {
  CloudRepositoryBindingState,
  CloudRepositorySyncStatus,
  ExistingLocalProjectLinkPreview,
  LocalOnlyMemberSummary,
  ProjectLocalSyncState
} from '../../shared/project-assistant-local-sync'
import type { Project } from '../../shared/project/project-types'
import {
  hasConfiguredHookScripts,
  safeCanonicalCloneKey,
  type LocalProjectStoreAdapter,
  type PersistedProjectBinding,
  type PersistedRepoBinding
} from './workspace-local-project-sync-store'

export async function evaluateRepoBinding(
  store: LocalProjectStoreAdapter,
  repoBinding: PersistedRepoBinding,
  linkMode: PersistedProjectBinding['linkMode']
): Promise<CloudRepositoryBindingState> {
  if (!repoBinding.localRepoId) {
    return {
      cloudRepositoryId: repoBinding.cloudRepositoryId,
      repositoryUrl: repoBinding.repositoryUrl,
      canonicalCloneKey: repoBinding.canonicalCloneKey,
      localMemberId: null,
      localRepoId: null,
      localPath: null,
      remoteUrl: null,
      status: 'unlinked'
    }
  }
  const repo = store.getRepo(repoBinding.localRepoId)
  if (!repo || !(await store.pathExists(repo.path))) {
    return {
      cloudRepositoryId: repoBinding.cloudRepositoryId,
      repositoryUrl: repoBinding.repositoryUrl,
      canonicalCloneKey: repoBinding.canonicalCloneKey,
      localMemberId: repoBinding.localMemberId,
      localRepoId: repoBinding.localRepoId,
      localPath: repo?.path ?? null,
      remoteUrl: null,
      status: 'missing'
    }
  }
  const remoteUrl = repo.kind === 'folder' ? null : await store.readRepoRemoteUrl(repo)
  const hasHooks = Boolean(await store.repoHasHooks?.(repo))
  const hooksTrusted = Boolean(repoBinding.hooksTrusted)
  const isMismatch =
    repo.kind !== 'folder' &&
    remoteUrl !== null &&
    safeCanonicalCloneKey(remoteUrl) !== repoBinding.canonicalCloneKey
  // Legacy bindings predate confirmedByUser: only user-linked ones count as confirmed without the flag.
  const status: CloudRepositorySyncStatus = isMismatch
    ? 'remote-mismatch'
    : (repoBinding.confirmedByUser ?? linkMode === 'user-linked')
      ? 'ready'
      : 'pending-confirmation'
  return {
    cloudRepositoryId: repoBinding.cloudRepositoryId,
    repositoryUrl: repoBinding.repositoryUrl,
    canonicalCloneKey: repoBinding.canonicalCloneKey,
    localMemberId: repoBinding.localMemberId,
    localRepoId: repo.id,
    localPath: repo.path,
    remoteUrl,
    status,
    hasHooks,
    hooksTrusted
  }
}

export function buildLocalOnlyMembers(
  store: LocalProjectStoreAdapter,
  localProject: Project | undefined,
  binding: PersistedProjectBinding
): LocalOnlyMemberSummary[] {
  if (!localProject) {
    return []
  }
  const managedMemberIds = new Set<string>()
  const managedRepoIds = new Set<string>()
  for (const repoBinding of Object.values(binding.repositories)) {
    if (repoBinding.localMemberId) {
      managedMemberIds.add(repoBinding.localMemberId)
    }
    if (repoBinding.localRepoId) {
      managedRepoIds.add(repoBinding.localRepoId)
    }
  }
  const members: LocalOnlyMemberSummary[] = []
  if (localProject.members) {
    for (const member of localProject.members) {
      if (managedMemberIds.has(member.id) || (member.repoId && managedRepoIds.has(member.repoId))) {
        continue
      }
      const repo = member.repoId ? store.getRepo(member.repoId) : undefined
      members.push({
        localMemberId: member.id,
        localRepoId: member.repoId ?? null,
        displayName: member.displayName,
        kind: member.kind,
        path: repo?.path ?? member.sourcePath ?? null
      })
    }
  } else {
    for (const repoId of localProject.sourceRepoIds) {
      if (managedRepoIds.has(repoId)) {
        continue
      }
      const repo = store.getRepo(repoId)
      if (!repo) {
        continue
      }
      members.push({
        localMemberId: repo.id,
        localRepoId: repo.id,
        displayName: repo.displayName,
        kind: repo.kind === 'folder' ? 'folder' : 'git',
        path: repo.path
      })
    }
  }
  return members.slice(0, 200)
}

export async function buildSyncState(
  store: LocalProjectStoreAdapter,
  cloudProjectId: string,
  binding: PersistedProjectBinding | undefined
): Promise<ProjectLocalSyncState> {
  if (!binding) {
    return {
      cloudProjectId,
      localProjectId: null,
      localProjectName: null,
      linkMode: null,
      customLocalName: false,
      repositories: [],
      localOnlyMembers: []
    }
  }
  const localProject = store.getProject(binding.localProjectId)
  const repositories = await Promise.all(
    Object.values(binding.repositories).map((entry) =>
      evaluateRepoBinding(store, entry, binding.linkMode)
    )
  )
  if (!localProject) {
    return {
      cloudProjectId,
      localProjectId: null,
      localProjectName: null,
      linkMode: null,
      customLocalName: false,
      repositories: repositories.map((repo) => ({ ...repo, localMemberId: null })),
      localOnlyMembers: []
    }
  }
  return {
    cloudProjectId,
    localProjectId: localProject.id,
    localProjectName: localProject.displayName,
    linkMode: binding.linkMode,
    customLocalName: binding.customLocalName,
    repositories: repositories.slice(0, 100),
    localOnlyMembers: buildLocalOnlyMembers(store, localProject, binding)
  }
}

export async function buildExistingProjectLinkPreview(
  store: LocalProjectStoreAdapter,
  localProjectId: string
): Promise<ExistingLocalProjectLinkPreview> {
  const project = store.getProject(localProjectId)
  if (!project) {
    throw new Error(`Local project not found: ${localProjectId}`)
  }
  const memberNames = new Set<string>()
  const projectRepoIds = new Set<string>(project.sourceRepoIds)
  for (const member of project.members ?? []) {
    memberNames.add(member.displayName)
    if (member.repoId) {
      projectRepoIds.add(member.repoId)
    }
  }
  for (const repoId of project.sourceRepoIds) {
    const repo = store.getRepo(repoId)
    if (repo) {
      memberNames.add(repo.displayName)
    }
  }
  const envVarNames = new Set<string>()
  for (const envName of Object.keys(project.config?.envVars ?? {})) {
    if (envName.trim()) {
      envVarNames.add(envName.trim())
    }
  }
  const secretNames = new Set<string>()
  for (const declaration of project.config?.secretDeclarations ?? []) {
    if (declaration.name.trim()) {
      secretNames.add(declaration.name.trim())
    }
  }
  const mcpServerNames = new Set<string>()
  for (const [serverName, entry] of Object.entries(project.config?.mcpServers ?? {})) {
    if (
      entry === true ||
      (typeof entry === 'object' && entry !== null && entry.enabled !== false)
    ) {
      mcpServerNames.add(serverName)
    }
  }
  const hookRepos = new Set<string>()
  for (const setup of store.getProjectHostSetups()) {
    if (setup.projectId !== project.id) {
      continue
    }
    if (setup.repoId) {
      projectRepoIds.add(setup.repoId)
    }
    if (hasConfiguredHookScripts(setup.hookSettings)) {
      hookRepos.add(setup.displayName)
    }
  }
  for (const repoId of projectRepoIds) {
    const repo = store.getRepo(repoId)
    if (!repo) {
      continue
    }
    const hasHooks = store.repoHasHooks
      ? await store.repoHasHooks(repo)
      : hasConfiguredHookScripts(repo.hookSettings)
    if (hasHooks) {
      hookRepos.add(repo.displayName)
    }
  }
  return {
    localProjectId: project.id,
    displayName: project.displayName,
    extraMemberNames: [...memberNames].slice(0, 200),
    envVarNames: [...envVarNames].slice(0, 200),
    secretNames: [...secretNames].slice(0, 200),
    mcpServerNames: [...mcpServerNames].slice(0, 200),
    hookRepos: [...hookRepos].slice(0, 200)
  }
}
