import type { Worktree } from '../../../../shared/worktree/types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getRepoHostIdentity } from '../../../../shared/repository/repo-host-identity'
import { resolveReviewRepository } from '@/lib/source-control/review/review-owner'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { useAppStore } from '@/store'
import { upsertAddedRepoWithProjectHostSetup } from '../sidebar/project-admission/completion/add-repo-store-upsert'
import { translate } from '@/i18n/i18n'

export async function pickRepositoryDirectory() {
  const path = await window.api.repos.pickFolder()
  if (!path) {
    return null
  }
  let result = await window.api.repos.add({ path, kind: 'git' })
  if ('error' in result && result.error.startsWith('Not a valid git repository:')) {
    result = await window.api.repos.add({ path, kind: 'folder' })
  }
  if ('error' in result) {
    throw new Error(result.error)
  }
  return upsertAddedRepoWithProjectHostSetup(result.repo, { runtimeEnvironmentId: null }).repo
}

// Desktop half of the doc 4.5 double check; mirrors the contract's GitRepositorySchema URL rule.
function isTrustedCloneUrl(value: string) {
  if (!URL.canParse(value)) {
    return false
  }
  const url = new URL(value)
  return (
    ((url.protocol === 'https:' && !url.username) ||
      (url.protocol === 'ssh:' && url.username === 'git')) &&
    !url.password &&
    !url.search &&
    !url.hash &&
    Boolean(url.hostname) &&
    !url.hostname.startsWith('-')
  )
}

export async function cloneWorkspaceRepository(url: string) {
  if (!isTrustedCloneUrl(url)) {
    throw new Error(
      translate(
        'projectAssistant.untrustedRepositoryUrl',
        'This repository URL is not an allowed https or ssh Git URL.'
      )
    )
  }
  const destination = await window.api.repos.getDefaultCreateProjectParent()
  const args = { url, destination }
  const target = await window.api.repos.checkCloneTarget(args)
  if (target.status === 'taken' && !target.suggestedFolderName) {
    throw new Error(
      translate(
        'projectAssistant.cloneLocationFull',
        'No free clone directory was found. Link an existing folder or free up a directory and retry.'
      )
    )
  }
  const repo = await window.api.repos.clone({
    ...args,
    folderName:
      target.status === 'free' ? target.folderName : (target.suggestedFolderName ?? undefined)
  })
  return upsertAddedRepoWithProjectHostSetup(repo, { runtimeEnvironmentId: null }).repo
}

export function repositoryDirectories(
  repo: Repo,
  repos: readonly Repo[],
  trees: readonly Worktree[]
) {
  return trees.filter((tree) => {
    if (tree.repoId !== repo.id || tree.isArchived) {
      return false
    }
    const owner = resolveReviewRepository(repos, tree)
    return owner && getRepoHostIdentity(owner) === getRepoHostIdentity(repo)
  })
}

export async function openRepositoryDirectory(repo: Repo, current: () => boolean) {
  const executionHostId = getRepoExecutionHostId(repo)
  const refreshed = await useAppStore
    .getState()
    .fetchWorktrees(repo.id, { executionHostId, requireAuthoritative: true })
  if (!current()) {
    return
  }
  const state = useAppStore.getState()
  const worktrees = repositoryDirectories(repo, state.repos, state.allWorktrees())
  const root =
    worktrees.find((tree) => tree.isMainWorktree) ??
    worktrees.find((tree) => tree.path === repo.path)
  if (
    !refreshed ||
    !root ||
    !activateAndRevealWorktree(root.id, { executionHostId, showWorkspaceList: true })
  ) {
    throw new Error(
      translate(
        'projectAssistant.directoryUnavailable',
        'The working directory is unavailable. Reconnect its host or link another folder.'
      )
    )
  }
  state.setRightSidebarTab('explorer')
  state.setRightSidebarOpen(true)
}
