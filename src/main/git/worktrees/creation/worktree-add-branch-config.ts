import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import type { AddWorktreeOptions, GitWorktreeExecOptions } from '../worktree-operation-options'
import { gitExecOptions } from '../worktree-operation-options'
import { parseRemoteTrackingLocalBaseRef } from './remote-tracking-local-base-ref'
import { gitConfigWrite } from './worktree-config-write'

export async function persistWorktreeCreationBase(
  worktreePath: string,
  branch: string,
  effectiveBase: string,
  options: GitWorktreeExecOptions = {}
): Promise<void> {
  const configKey = `branch.${branch}.base`
  try {
    await gitConfigWrite(
      ['config', '--local', '--replace-all', configKey, effectiveBase],
      worktreePath,
      options
    )
  } catch (error) {
    console.warn(`addWorktree: failed to set ${configKey} for ${worktreePath}`, error)
    try {
      await gitConfigWrite(['config', '--local', '--unset-all', configKey], worktreePath, options)
    } catch (unsetError) {
      console.warn(
        `addWorktree: failed to unset stale ${configKey} for ${worktreePath}`,
        unsetError
      )
    }
  }
}

export async function configurePushAutoSetupRemote(
  worktreePath: string,
  options: GitWorktreeExecOptions
): Promise<void> {
  try {
    let alreadySet = false
    try {
      await gitExecFileAsync(['config', '--get', 'push.autoSetupRemote'], {
        ...gitExecOptions(worktreePath, options)
      })
      alreadySet = true
    } catch (readError) {
      const code =
        typeof readError === 'object' && readError !== null && 'code' in readError
          ? readError.code
          : undefined
      if (code !== 1) {
        throw readError
      }
    }
    if (!alreadySet) {
      await gitConfigWrite(
        ['config', '--local', 'push.autoSetupRemote', 'true'],
        worktreePath,
        options
      )
    }
  } catch (error) {
    console.warn(`addWorktree: failed to set push.autoSetupRemote for ${worktreePath}`, error)
  }
}

export async function trackSameNameRemoteBase(
  worktreePath: string,
  branch: string,
  baseBranch: string,
  effectiveBase: string,
  options: AddWorktreeOptions
): Promise<boolean> {
  if (!effectiveBase.startsWith('refs/remotes/')) {
    return false
  }
  const parsed = parseRemoteTrackingLocalBaseRef(
    baseBranch,
    effectiveBase,
    options.remoteTrackingBase
  )
  if (parsed?.localBranch !== branch) {
    return false
  }
  try {
    await gitConfigWrite(
      ['branch', '--set-upstream-to', effectiveBase, branch],
      worktreePath,
      options
    )
    return true
  } catch (error) {
    console.warn(`addWorktree: failed to track ${effectiveBase} for ${branch}`, error)
    return false
  }
}
