import { randomUUID } from 'node:crypto'
import type { WorkspaceRepositoryItem } from '@orca-cloud/project-assistant-contract'
import type { ProjectMember } from '../../shared/project/project-types'
import type { Repo } from '../../shared/repository/repo-types'
import {
  safeCanonicalCloneKey,
  type ActiveWorkspaceAccount,
  type LocalProjectStoreAdapter,
  type PersistedLocalSyncStore,
  type PersistedProjectBinding,
  type PersistedRepoBinding
} from './workspace-local-project-sync-store'

async function findMatchingLocalRepo(
  store: LocalProjectStoreAdapter,
  targetCanonicalKey: string,
  excludeRepoIds: ReadonlySet<string>
): Promise<Repo | undefined> {
  const matches: Repo[] = []
  for (const repo of store.getRepos()) {
    if (repo.kind === 'folder' || excludeRepoIds.has(repo.id)) {
      continue
    }
    if (!(await store.pathExists(repo.path))) {
      continue
    }
    const remoteUrl = await store.readRepoRemoteUrl(repo)
    if (safeCanonicalCloneKey(remoteUrl) === targetCanonicalKey) {
      matches.push(repo)
    }
  }
  // Ambiguous clones are never auto-bound; the user picks one explicitly.
  return matches.length === 1 ? matches[0] : undefined
}

function syncMemberCatalogMetadata(
  member: ProjectMember,
  repo: Repo,
  metadata: { name?: string; defaultBranch?: string; description?: string }
): { member: ProjectMember; mutated: boolean } {
  const nextKind = repo.kind === 'folder' ? 'folder' : 'git'
  const nextDisplayName = metadata.name || repo.displayName
  const nextDefaultBranch = metadata.defaultBranch || undefined
  const nextDescription = metadata.description || undefined
  if (
    member.repoId === repo.id &&
    member.kind === nextKind &&
    member.displayName === nextDisplayName &&
    member.defaultBaseBranch === nextDefaultBranch &&
    member.description === nextDescription
  ) {
    return { member, mutated: false }
  }
  const next: ProjectMember = {
    ...member,
    repoId: repo.id,
    kind: nextKind,
    displayName: nextDisplayName
  }
  if (nextDefaultBranch !== undefined) {
    next.defaultBaseBranch = nextDefaultBranch
  } else {
    delete next.defaultBaseBranch
  }
  if (nextDescription !== undefined) {
    next.description = nextDescription
  } else {
    delete next.description
  }
  return { member: next, mutated: true }
}

export function ensureMemberForRepo(
  members: ProjectMember[],
  repo: Repo,
  preferredMemberId: string | null,
  metadata: { name?: string; defaultBranch?: string; description?: string },
  syncMetadata = true
): { memberId: string; createdBySync: boolean; mutated: boolean } {
  const existingRepoIndex = members.findIndex((member) => member.repoId === repo.id)
  if (existingRepoIndex !== -1) {
    const current = members[existingRepoIndex]!
    if (!syncMetadata) {
      return { memberId: current.id, createdBySync: false, mutated: false }
    }
    const synced = syncMemberCatalogMetadata(current, repo, metadata)
    if (synced.mutated) {
      members[existingRepoIndex] = synced.member
    }
    return { memberId: current.id, createdBySync: false, mutated: synced.mutated }
  }
  if (preferredMemberId) {
    const existingIdIndex = members.findIndex((member) => member.id === preferredMemberId)
    if (existingIdIndex !== -1) {
      const current = members[existingIdIndex]!
      if (!syncMetadata) {
        return { memberId: current.id, createdBySync: true, mutated: false }
      }
      const synced = syncMemberCatalogMetadata(current, repo, metadata)
      if (synced.mutated) {
        members[existingIdIndex] = synced.member
      }
      return { memberId: current.id, createdBySync: true, mutated: synced.mutated }
    }
  }
  const memberId = `cloud_mem_${randomUUID()}`
  members.push({
    id: memberId,
    displayName: metadata.name || repo.displayName,
    kind: repo.kind === 'folder' ? 'folder' : 'git',
    repoId: repo.id,
    ...(metadata.defaultBranch ? { defaultBaseBranch: metadata.defaultBranch } : {}),
    ...(metadata.description ? { description: metadata.description } : {})
  })
  return { memberId, createdBySync: true, mutated: true }
}

export async function reconcileCloudProjectSync(input: {
  store: LocalProjectStoreAdapter
  persisted: PersistedLocalSyncStore
  scopeKey: string
  account: ActiveWorkspaceAccount
  cloudProjectId: string
  cloudProjectName: string
  items: readonly WorkspaceRepositoryItem[]
}): Promise<PersistedProjectBinding> {
  const { store, persisted, scopeKey, account, cloudProjectId, cloudProjectName, items } = input
  let binding = persisted.projects[scopeKey]
  let localProject = binding ? store.getProject(binding.localProjectId) : undefined

  if (!binding || !localProject) {
    // Always create an isolated standalone project with empty config rather than attaching to an existing local project.
    const created = store.createProject({
      displayName: cloudProjectName,
      members: [],
      config: {}
    })
    localProject = created
    binding = {
      apiOrigin: account.apiOrigin,
      subject: account.subject,
      cloudProjectId,
      localProjectId: created.id,
      linkMode: 'cloud-managed',
      customLocalName: false,
      lastSyncedCloudName: cloudProjectName,
      repositories: binding?.repositories ?? {}
    }
    persisted.projects[scopeKey] = binding
  } else {
    if (binding.linkMode === 'cloud-managed' && !binding.customLocalName) {
      if (binding.lastSyncedCloudName && localProject.displayName !== binding.lastSyncedCloudName) {
        binding.customLocalName = true
      } else if (localProject.displayName !== cloudProjectName) {
        localProject =
          store.updateProject(localProject.id, { displayName: cloudProjectName }) ?? localProject
      }
    }
    binding.lastSyncedCloudName = cloudProjectName
  }

  for (const item of items) {
    if (safeCanonicalCloneKey(item.repositoryUrl) !== item.canonicalCloneKey) {
      throw new Error(`Cloud repository key does not match its URL: ${item.repositoryId}`)
    }
  }

  const syncMetadata = binding.linkMode === 'cloud-managed'
  const nextMembers: ProjectMember[] = [...(localProject.members ?? [])]
  let membersMutated = false
  const incomingIds = new Set(items.map((item) => item.repositoryId))

  // Non-destructive removal: drop only cloud-managed tracking entries, never delete underlying local Repos or files.
  for (const [existingCloudRepoId, existingBinding] of Object.entries(binding.repositories)) {
    if (incomingIds.has(existingCloudRepoId)) {
      continue
    }
    if (
      binding.linkMode === 'cloud-managed' &&
      existingBinding.createdBySync &&
      existingBinding.localMemberId
    ) {
      const idx = nextMembers.findIndex((member) => member.id === existingBinding.localMemberId)
      if (idx !== -1) {
        nextMembers.splice(idx, 1)
        membersMutated = true
      }
    }
  }

  const claimedRepoIds = new Set<string>()
  for (const item of items) {
    const existing = binding.repositories[item.repositoryId]
    if (existing?.localRepoId) {
      claimedRepoIds.add(existing.localRepoId)
    }
  }

  const nextRepositories: Record<string, PersistedRepoBinding> = {}
  for (const item of items) {
    const existing = binding.repositories[item.repositoryId]
    let localRepoId = existing?.localRepoId ?? null
    let localMemberId = existing?.localMemberId ?? null
    let createdBySync = existing?.createdBySync ?? false
    const explicitlyUnbound = existing?.explicitlyUnbound ?? false
    let confirmedByUser = existing?.confirmedByUser
    const hooksTrusted = existing?.hooksTrusted

    if (localRepoId) {
      const repo = store.getRepo(localRepoId)
      if (repo) {
        const attached = ensureMemberForRepo(nextMembers, repo, localMemberId, item, syncMetadata)
        localMemberId = attached.memberId
        createdBySync = createdBySync || attached.createdBySync
        membersMutated = membersMutated || attached.mutated
      }
    } else if (!explicitlyUnbound && !item.repositoryUrl.startsWith('local-git://')) {
      const matched = await findMatchingLocalRepo(store, item.canonicalCloneKey, claimedRepoIds)
      if (matched) {
        claimedRepoIds.add(matched.id)
        localRepoId = matched.id
        confirmedByUser = binding.linkMode === 'user-linked'
        const attached = ensureMemberForRepo(
          nextMembers,
          matched,
          localMemberId,
          item,
          syncMetadata
        )
        localMemberId = attached.memberId
        createdBySync = attached.createdBySync
        membersMutated = membersMutated || attached.mutated
      }
    }

    nextRepositories[item.repositoryId] = {
      cloudRepositoryId: item.repositoryId,
      localMemberId,
      localRepoId,
      origin: 'cloud-managed',
      repositoryUrl: item.repositoryUrl,
      canonicalCloneKey: item.canonicalCloneKey,
      name: item.name,
      ...(item.defaultBranch !== undefined ? { defaultBranch: item.defaultBranch } : {}),
      description: item.description,
      ...(createdBySync ? { createdBySync: true } : {}),
      ...(explicitlyUnbound ? { explicitlyUnbound: true } : {}),
      ...(confirmedByUser !== undefined ? { confirmedByUser } : {}),
      ...(hooksTrusted !== undefined ? { hooksTrusted } : {})
    }
  }

  binding.repositories = nextRepositories
  if (membersMutated) {
    store.updateProject(localProject.id, { members: nextMembers })
  }
  return binding
}
