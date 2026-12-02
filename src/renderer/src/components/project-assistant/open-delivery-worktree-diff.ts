import { canonicalCloneKey, type ReviewGitDelivery } from '@orca-cloud/project-assistant-contract'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import {
  getRepoExecutionHostId,
  getRepoSshConnectionId
} from '../../../../shared/execution-host/execution-host'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import type { Repo } from '../../../../shared/repository/repo-types'
import { fetchRuntimeGit } from '@/runtime/source-control/git/runtime-git-sync-client'
import { branchName } from '@/lib/source-control/branches/branch-name'
import { resolveReviewRepository } from '@/lib/source-control/review/review-owner'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  getRuntimeGitBranchCompare,
  getRuntimeGitCommitCompare
} from '@/runtime/source-control/git/runtime-git-diff-client'
import { getRuntimeGitStatus } from '@/runtime/source-control/git/runtime-git-status-client'
import { useAppStore } from '@/store'
import { selectDetectedWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'

function findDeliveryWorktree(path: string) {
  const state = useAppStore.getState()
  const detected = Object.values(selectDetectedWorktreesByRepo(state)).flatMap(
    (group) => group.worktrees
  )
  const key = normalizeRuntimePathForComparison(path)
  const matches = new Map(
    [...detected, ...state.allWorktrees()]
      .filter((worktree) => normalizeRuntimePathForComparison(worktree.path) === key)
      .map(
        (worktree) =>
          [
            JSON.stringify([worktree.runtimeOwnerEnvironmentId, getWorktreeHostIdentity(worktree)]),
            worktree
          ] as const
      )
  )
  return matches.size === 1 ? matches.values().next().value : undefined
}

export async function resolveDeliveryWorktree(delivery: ReviewGitDelivery, signal: AbortSignal) {
  let worktree = findDeliveryWorktree(delivery.worktreePath)
  if (!worktree) {
    await useAppStore.getState().fetchAllWorktrees()
    signal.throwIfAborted()
    worktree = findDeliveryWorktree(delivery.worktreePath)
  }
  if (!worktree) {
    return null
  }
  const repo = resolveReviewRepository(useAppStore.getState().repos, worktree)
  return repo ? { worktree, repo } : null
}

export const reviewCloneKey = (repo: Repo) =>
  JSON.stringify([getRepoExecutionHostId(repo), repo.id])

function matchingClone(repo: Repo, url: string) {
  const remote = repo.gitRemoteIdentity?.remoteUrl
  if (!remote) {
    return false
  }
  try {
    return canonicalCloneKey(remote) === canonicalCloneKey(url)
  } catch {
    return false
  }
}

function resolveReviewClone(delivery: ReviewGitDelivery, selectedClone?: string) {
  const state = useAppStore.getState()
  const repos = state.repos.filter(
    (repo) =>
      repo.kind !== 'folder' &&
      (selectedClone
        ? reviewCloneKey(repo) === selectedClone
        : delivery.repositoryUrl && matchingClone(repo, delivery.repositoryUrl))
  )
  if (repos.length !== 1) {
    return null
  }
  const repo = repos[0]
  const candidates = state
    .allWorktrees()
    .filter((worktree) => resolveReviewRepository(state.repos, worktree, repo) !== null)
  const worktree = candidates.find((item) => item.isMainWorktree) ?? candidates[0]
  return worktree ? { repo, worktree } : null
}

export async function openDeliveryWorktreeDiff(
  delivery: ReviewGitDelivery,
  signal: AbortSignal,
  selectedClone?: string
) {
  const original = selectedClone ? null : await resolveDeliveryWorktree(delivery, signal)
  const owner = original ?? resolveReviewClone(delivery, selectedClone)
  signal.throwIfAborted()
  if (!owner) {
    return 'missing'
  }
  const { worktree, repo } = owner
  const executionHostId = getRepoExecutionHostId(repo)
  const target = ipcOrRuntimeTargetForHostId(executionHostId)
  if (!target) {
    return 'missing'
  }
  const context = {
    worktreeId: worktree.id,
    worktreePath: worktree.path,
    connectionId: getRepoSshConnectionId(repo) ?? undefined,
    target
  }
  const options = {
    executionHostId,
    runtimeEnvironmentId: target.kind === 'environment' ? target.environmentId : null
  }
  if (delivery.snapshotSha || !delivery.hasUncommittedChanges) {
    const readPinned = async () => {
      if (delivery.snapshotSha) {
        const snapshot = await getRuntimeGitCommitCompare(context, delivery.snapshotSha)
        signal.throwIfAborted()
        if (
          snapshot.summary.status === 'ready' &&
          snapshot.summary.commitOid === delivery.snapshotSha &&
          snapshot.summary.parentOid === delivery.baseSha
        ) {
          return snapshot
        }
      }
      if (delivery.hasUncommittedChanges) {
        return null
      }
      const range = await getRuntimeGitCommitCompare(context, delivery.headSha, delivery.baseSha)
      signal.throwIfAborted()
      return range.summary.status === 'ready' &&
        range.summary.commitOid === delivery.headSha &&
        range.summary.parentOid === delivery.baseSha
        ? range
        : null
    }
    let pinned = await readPinned()
    if (!pinned && !original && !delivery.hasUncommittedChanges) {
      await fetchRuntimeGit(context)
      signal.throwIfAborted()
      pinned = await readPinned()
    }
    if (!pinned) {
      return 'unavailable'
    }
    if (!activateAndRevealWorktree(worktree.id, { ...options, providesInitialSurface: true })) {
      return 'missing'
    }
    useAppStore
      .getState()
      .openCommitAllDiffs(
        worktree.id,
        worktree.path,
        pinned.summary,
        pinned.entries,
        undefined,
        undefined,
        options
      )
    return 'opened'
  }
  if (!original || delivery.snapshotSha === null) {
    return 'unavailable'
  }
  const [status, compare] = await Promise.all([
    getRuntimeGitStatus(context, { signal, admissionTier: 'interactive' }),
    getRuntimeGitBranchCompare(context, delivery.baseSha)
  ])
  signal.throwIfAborted()
  if (
    status.readError ||
    (delivery.hasUncommittedChanges && status.didHitLimit) ||
    compare.summary.status !== 'ready' ||
    compare.summary.baseOid !== delivery.baseSha ||
    !compare.summary.mergeBase
  ) {
    return 'unavailable'
  }
  if (
    compare.summary.headOid !== delivery.headSha ||
    (status.head && status.head !== delivery.headSha) ||
    (status.branch ? branchName(status.branch) : null) !== delivery.branch
  ) {
    return 'changed'
  }
  if (!activateAndRevealWorktree(worktree.id, { ...options, providesInitialSurface: true })) {
    return 'missing'
  }
  const state = useAppStore.getState()
  const entries = delivery.hasUncommittedChanges ? status.entries : []
  state.openAllDiffs(worktree.id, worktree.path, undefined, undefined, entries, {
    ...options,
    branchSnapshot: compare
  })
  state.setRightSidebarTab('source-control')
  state.setRightSidebarOpen(true)
  return 'opened'
}
