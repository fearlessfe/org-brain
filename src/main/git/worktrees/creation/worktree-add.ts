import { GitCommandTimeoutError } from '../../../../shared/git/commands/git-command-timeout'
import { resolveWorktreeAddBaseRef } from '../../../../shared/worktree/base-refs/base-ref'
import type { LocalBaseRefRefreshResult } from '../../../../shared/worktree/base-refs/base-ref-drift-types'
import { windowsLongPathGitArgs } from '../../../../shared/git/compatibility/windows-long-path-git-args'
import { checkoutWorkersGitArgs } from './checkout-workers-git-args'
import { withRepoRefMaintenancePaused } from '../../refs/maintenance/local-repo-ref-maintenance'
import { runWithGitReadCacheInvalidation } from '../../source-control/git-read-cache-invalidation'
import { invalidateWslLinkedWorktreeGitRouting } from '../../command-runner/host-routing/wsl-linked-worktree-git-routing'
import {
  fastForwardCheckedOutLocalBaseAfterCreate,
  getLocalBaseRefUpdateSuggestionForWorktreeCreate,
  refreshLocalBaseRefForWorktreeCreate
} from './worktree-base-refresh'
import { parseRemoteTrackingLocalBaseRef } from './remote-tracking-local-base-ref'
import { resolveWorktreeBaseCommitOid } from './worktree-base-ref-probe'
import type { AddWorktreeOptions, AddWorktreeResult } from '../worktree-operation-options'
import { worktreeAddTimeoutMessage } from '../worktree-operation-options'
import { bumpWorktreeScanGeneration } from '../catalog/worktree-scan-cache'
import { assertNoPendingWorktreeRemovalConflict } from '../../../workspaces/removal/worktree-removal-table'
import { createWorktreeCheckoutProgressReader } from './worktree-checkout-progress'
import { runWorktreeAddWithMissingRegistrationRecovery } from './worktree-add-missing-registration'
import {
  configurePushAutoSetupRemote,
  persistWorktreeCreationBase,
  trackSameNameRemoteBase
} from './worktree-add-branch-config'

export { configurePushAutoSetupRemote, persistWorktreeCreationBase, trackSameNameRemoteBase }

export type WorktreeAddBaseContext = Pick<AddWorktreeResult, 'localBaseRefUpdateSuggestion'> & {
  effectiveBase: string
  effectiveBaseOid?: string
  /** Never rejects; refresh can overlap creation from the remote-tracking commit. */
  pendingLocalBaseRefRefresh?: Promise<LocalBaseRefRefreshResult | undefined>
  /** Call once the create succeeded; updates a checked-out base in the background. */
  updateCheckedOutLocalBase?: () => void
}

export async function resolveWorktreeAddBaseContext(
  repoPath: string,
  baseBranch: string,
  refreshLocalBaseRef: boolean,
  options: AddWorktreeOptions,
  createdBranch: string
): Promise<WorktreeAddBaseContext> {
  let effectiveBaseOid: string | null = null
  const effectiveBase = await resolveWorktreeAddBaseRef(baseBranch, async (qualifiedRef) => {
    effectiveBaseOid = await resolveWorktreeBaseCommitOid(repoPath, qualifiedRef, options)
    return effectiveBaseOid !== null
  })
  // -b rejects existing branches; refreshing the branch it creates would race its own ref write.
  const createsLocalBaseBranch =
    parseRemoteTrackingLocalBaseRef(baseBranch, effectiveBase, options.remoteTrackingBase)
      ?.localBranch === createdBranch
  const pendingLocalBaseRefRefresh =
    refreshLocalBaseRef && !createsLocalBaseBranch
      ? refreshLocalBaseRefForWorktreeCreate(
          repoPath,
          baseBranch,
          effectiveBase,
          options.remoteTrackingBase,
          options
        ).catch((error: unknown) => {
          // An advisory refresh must not fail a checkout that may already have succeeded.
          console.warn('addWorktree: local base ref refresh failed unexpectedly', error)
          return undefined
        })
      : undefined
  const localBaseRefUpdateSuggestion =
    !refreshLocalBaseRef && options.suggestLocalBaseRefUpdate
      ? await getLocalBaseRefUpdateSuggestionForWorktreeCreate(
          repoPath,
          baseBranch,
          effectiveBase,
          options.remoteTrackingBase,
          options
        )
      : undefined
  return {
    effectiveBase,
    // Refresh/suggestion work can span ref changes; only reuse the immediate resolution probe.
    ...(!refreshLocalBaseRef && !options.suggestLocalBaseRefUpdate && effectiveBaseOid
      ? { effectiveBaseOid }
      : {}),
    ...(pendingLocalBaseRefRefresh
      ? {
          pendingLocalBaseRefRefresh,
          updateCheckedOutLocalBase: () =>
            fastForwardCheckedOutLocalBaseAfterCreate(repoPath, baseBranch, effectiveBase, options)
        }
      : {}),
    ...(localBaseRefUpdateSuggestion ? { localBaseRefUpdateSuggestion } : {})
  }
}

type AddWorktreeOutcome = { result: AddWorktreeResult; updateCheckedOutLocalBase?: () => void }

/** Create a worktree; new branches record base lineage and may enable repo-wide push.autoSetupRemote. */
export async function addWorktree(
  ...args: Parameters<typeof addWorktreeDeferringLocalBaseUpdate>
): Promise<AddWorktreeResult> {
  const { result, updateCheckedOutLocalBase } = await addWorktreeDeferringLocalBaseUpdate(...args)
  updateCheckedOutLocalBase?.()
  return result
}

/** For callers with checkout work left: they start the checked-out base update once it is done. */
export async function addWorktreeDeferringLocalBaseUpdate(
  repoPath: string,
  worktreePath: string,
  branch: string,
  baseBranch?: string,
  refreshLocalBaseRef = false,
  noCheckout = false,
  options: AddWorktreeOptions = {}
): Promise<AddWorktreeOutcome> {
  try {
    return await withRepoRefMaintenancePaused('worktree-add', () =>
      runWithGitReadCacheInvalidation(() =>
        performAddWorktree(
          repoPath,
          worktreePath,
          branch,
          baseBranch,
          refreshLocalBaseRef,
          noCheckout,
          options
        )
      )
    )
  } finally {
    bumpWorktreeScanGeneration(repoPath)
  }
}

async function performAddWorktree(
  repoPath: string,
  worktreePath: string,
  branch: string,
  baseBranch?: string,
  refreshLocalBaseRef = false,
  noCheckout = false,
  options: AddWorktreeOptions = {}
): Promise<AddWorktreeOutcome> {
  // Wait for background removal ownership to end before reusing its path or branch.
  assertNoPendingWorktreeRemovalConflict(repoPath, { worktreePath, branch })
  let baseContext: WorktreeAddBaseContext | undefined
  const args = [...windowsLongPathGitArgs(repoPath), 'worktree', 'add']
  let effectiveBase: string | undefined
  if (options.trackRemoteBranch && !baseBranch) {
    throw new Error('Reuse branch requires a remote-tracking ref when the local branch is missing.')
  }
  // Overlaps base resolution; never rejects.
  const checkoutWorkersArgs = noCheckout ? [] : checkoutWorkersGitArgs(repoPath, options)
  if (noCheckout) {
    args.push('--no-checkout')
  }
  if (options.detach) {
    args.push('--detach', worktreePath)
    if (baseBranch && baseBranch !== 'HEAD') {
      baseContext = await resolveWorktreeAddBaseContext(
        repoPath,
        baseBranch,
        refreshLocalBaseRef,
        options,
        ''
      )
      effectiveBase = baseContext.effectiveBase
      args.push(baseContext.effectiveBaseOid ?? effectiveBase)
    } else {
      args.push('HEAD')
    }
  } else if (options.checkoutExistingBranch) {
    args.push(worktreePath, branch)
  } else {
    // Avoid inheriting the base's upstream; same-name remote bases are tracked explicitly afterward.
    args.push('--no-track', '-b', branch, worktreePath)
    if (baseBranch) {
      baseContext = await resolveWorktreeAddBaseContext(
        repoPath,
        baseBranch,
        refreshLocalBaseRef,
        options,
        branch
      )
      effectiveBase = baseContext.effectiveBase
      if (options.trackRemoteBranch && !effectiveBase.startsWith('refs/remotes/')) {
        throw new Error(
          'Reuse branch requires a remote-tracking ref when the local branch is missing.'
        )
      }
      // Pin to the probed commit OID when available so creation and failure cleanup share one start point.
      args.push(baseContext.effectiveBaseOid ?? effectiveBase)
    }
  }
  // Read Git's existing stderr meter without requesting extra progress output.
  const checkoutProgress =
    options.onCheckoutProgress && !noCheckout
      ? createWorktreeCheckoutProgressReader(options.onCheckoutProgress)
      : null
  try {
    await runWorktreeAddWithMissingRegistrationRecovery({
      repoPath,
      worktreePath,
      branch,
      base: baseContext,
      addArgs: args,
      checkoutWorkersArgs,
      noCheckout,
      options,
      onStderr: checkoutProgress?.read
    })
  } catch (error) {
    // Settle the refresh before leaving the caller's maintenance pause on failure.
    await baseContext?.pendingLocalBaseRefRefresh
    if (error instanceof GitCommandTimeoutError) {
      error.message = worktreeAddTimeoutMessage(error.timeoutMs)
    }
    throw error
  } finally {
    checkoutProgress?.close()
    // Even late failures can rewrite .git; invalidate pre-create routing before follow-up commands.
    invalidateWslLinkedWorktreeGitRouting(worktreePath)
  }

  if (options.checkoutExistingBranch || options.detach) {
    return { result: {} }
  }

  let upstreamWarning: string | undefined
  if (effectiveBase && baseBranch) {
    await persistWorktreeCreationBase(worktreePath, branch, effectiveBase, options)
    const tracked = await trackSameNameRemoteBase(
      worktreePath,
      branch,
      baseBranch,
      effectiveBase,
      options
    )
    if (options.trackRemoteBranch && !tracked) {
      upstreamWarning = `Could not set ${effectiveBase} as the upstream of "${branch}". Check the push destination before pushing; Git may use a different remote.`
    }
  }

  // Git >= 2.37 can set an upstream on first push; --local intentionally writes shared repo config.
  await configurePushAutoSetupRemote(worktreePath, options)
  const localBaseRefRefresh = await baseContext?.pendingLocalBaseRefRefresh
  const localBaseRefUpdateSuggestion = baseContext?.localBaseRefUpdateSuggestion
  return {
    result: {
      ...(localBaseRefRefresh ? { localBaseRefRefresh } : {}),
      ...(upstreamWarning ? { upstreamWarning } : {}),
      ...(localBaseRefUpdateSuggestion ? { localBaseRefUpdateSuggestion } : {})
    },
    updateCheckedOutLocalBase: baseContext?.updateCheckedOutLocalBase
  }
}
