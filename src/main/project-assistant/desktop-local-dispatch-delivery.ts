import { runTaskFolderGit } from '../runtime/workspaces/task-folder/task-folder-git'

export type DesktopDispatchDeliveryBaseline = {
  baseHeadSha: string
  remoteRefs: string
}

export async function captureDesktopDispatchDeliveryBaseline(
  repoPath: string
): Promise<DesktopDispatchDeliveryBaseline> {
  const [baseHeadSha, remoteRefs] = await Promise.all([
    runTaskFolderGit(repoPath, ['rev-parse', 'HEAD']),
    runTaskFolderGit(repoPath, [
      'for-each-ref',
      '--format=%(refname) %(objectname)',
      'refs/remotes'
    ])
  ])
  if (!baseHeadSha.trim()) {
    throw new Error('Failed to resolve base HEAD SHA for local-worktree-only policy.')
  }
  return { baseHeadSha: baseHeadSha.trim(), remoteRefs }
}

export async function verifyDesktopDispatchDeliveryPolicy(
  worktreePath: string,
  baseline: DesktopDispatchDeliveryBaseline | undefined
): Promise<string | null> {
  if (!baseline) {
    return 'Delivery policy violation: missing base HEAD and remote ref snapshot for local-worktree-only verification.'
  }
  const [currentHead, remoteRefs] = await Promise.all([
    runTaskFolderGit(worktreePath, ['rev-parse', 'HEAD']).catch(() => ''),
    runTaskFolderGit(worktreePath, [
      'for-each-ref',
      '--format=%(refname) %(objectname)',
      'refs/remotes'
    ]).catch(() => null)
  ])
  if (!currentHead.trim() || remoteRefs === null) {
    return 'Delivery policy violation: unable to verify worktree HEAD and remote refs for local-worktree-only policy.'
  }
  if (currentHead.trim() !== baseline.baseHeadSha) {
    return 'Delivery policy violation: agent committed to branch despite local-worktree-only policy.'
  }
  if (remoteRefs !== baseline.remoteRefs) {
    return 'Delivery policy violation: remote refs changed despite no-push local-worktree-only policy.'
  }
  return null
}
