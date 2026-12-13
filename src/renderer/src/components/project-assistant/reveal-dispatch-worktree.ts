import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { useAppStore } from '@/store'

export async function revealDispatchWorktree(
  worktreeId: string,
  onSettled: () => void
): Promise<void> {
  try {
    if (!activateAndRevealWorktree(worktreeId, { providesInitialSurface: true })) {
      await useAppStore.getState().fetchAllWorktrees()
      activateAndRevealWorktree(worktreeId, { providesInitialSurface: true })
    }
  } finally {
    onSettled()
  }
}
