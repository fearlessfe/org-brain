import type { GitDelivery } from '@orca-cloud/project-assistant-contract'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import {
  getRepoExecutionHostId,
  getRepoSshConnectionId
} from '../../../../shared/execution-host/execution-host'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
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

export async function resolveDeliveryWorktree(delivery: GitDelivery, signal: AbortSignal) {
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

export async function openDeliveryWorktreeDiff(delivery: GitDelivery, signal: AbortSignal) {
  const owner = await resolveDeliveryWorktree(delivery, signal)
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
  if (delivery.snapshotSha) {
    const { summary, entries } = await getRuntimeGitCommitCompare(context, delivery.snapshotSha)
    signal.throwIfAborted()
    if (
      summary.status !== 'ready' ||
      summary.commitOid !== delivery.snapshotSha ||
      summary.parentOid !== delivery.baseSha
    ) {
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
        summary,
        entries,
        undefined,
        undefined,
        options
      )
    return 'opened'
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
