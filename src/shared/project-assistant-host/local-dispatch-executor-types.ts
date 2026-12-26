import type {
  LocalDispatchDiffStatsLedger,
  LocalDispatchLedgerState
} from './local-dispatch-ledger'

export type ReadyLocalDispatchRepository = {
  cloudRepositoryId: string
  localRepoId: string | null
  localPath: string
  hooksTrusted: boolean
}

export type LocalDispatchNativeWorkerPhase =
  | 'starting'
  | 'running'
  | 'awaiting-approval'
  | 'awaiting-input'
  | 'completed'
  | 'failed'
  | 'stopped'

export type LocalDispatchNativeWorkerSnapshot = {
  nativeDispatchId: string
  taskId: string
  runId: string
  worktreeId: string | null
  sessionId: string | null
  ptyId?: string | null
  phase: LocalDispatchNativeWorkerPhase
  stageLabel: string | null
  summaryText: string | null
  diffStats: LocalDispatchDiffStatsLedger | null
  errorMessage: string | null
}

export type StartNativeLocalDispatchInput = {
  dispatchId: string
  attemptId: string
  externalDispatchKey: string
  projectFolder?: { projectId: string; scope: string; projectName?: string }
  action: 'inspect' | 'modify'
  executionPolicy: 'read-only' | 'workspace-write'
  agent: 'codex' | 'claude' | 'kimi' | 'pi'
  localRepoId: string | null
  hooksTrusted: boolean
  worktreeName: string
  branchName: string | null
  taskTitle: string
  taskPrompt: string
  /** Transient per-attempt read-only context token (never logged or uploaded). */
  contextToken?: string | null
}

export type LocalDispatchNativeExecutor = {
  isAvailable(): boolean
  lookupByExternalKey(
    externalDispatchKey: string,
    action: 'inspect' | 'modify'
  ): Promise<LocalDispatchNativeWorkerSnapshot | null>
  observeDispatch(
    nativeDispatchId: string,
    action: 'inspect' | 'modify'
  ): Promise<LocalDispatchNativeWorkerSnapshot | null>
  startDispatch(input: StartNativeLocalDispatchInput): Promise<LocalDispatchNativeWorkerSnapshot>
  stopDispatch(nativeDispatchId: string, reason: string): Promise<boolean>
  /** Fallback reconciliation stop when ledger state is missing or corrupted. */
  stopByDispatchId?(dispatchId: string, reason: string): Promise<boolean>
  /** Retry pending ephemeral artifact/worktree cleanups even after cloud settlement. */
  sweepPendingCleanups?(): Promise<void>
  subscribeChanges(listener: (changedNativeDispatchIds?: ReadonlySet<string>) => void): () => void
}

export function buildLocalDispatchWorkerSpec(input: {
  projectWorkspace?: boolean
  temporaryWorkspace?: boolean
  action: 'inspect' | 'modify'
  taskTitle: string
  taskPrompt: string
}): string {
  if (input.projectWorkspace) {
    return `${input.taskPrompt.trim()}\n\n---\nWork only in the provided project directory. Files persist across tasks. Preserve existing work and summarize changes in your reply.`
  }
  if (input.temporaryWorkspace) {
    return `${input.taskPrompt.trim()}\n\n---\nUse only the empty temporary directory provided for this task. No project repository is linked. Return the full result in your reply. Temporary files will be removed.`
  }
  const directive =
    input.action === 'inspect'
      ? 'Execution policy: read-only inspection in a temporary detached Git worktree. Do NOT modify files or run mutating git commands. Report your findings concisely using worker_done.'
      : 'Execution policy: isolated local Git worktree modification (gitDelivery: local-worktree-only). Make and verify the requested changes in this worktree only. Do NOT run git commit, git push, or gh pr create; leave uncommitted edits in the worktree for user review, then report a concise change summary using worker_done.'
  return `${input.taskPrompt.trim()}\n\n---\n${directive}`
}

export function mapSnapshotPhaseToLedgerState(
  phase: LocalDispatchNativeWorkerPhase
): LocalDispatchLedgerState {
  switch (phase) {
    case 'starting':
      return 'worker-starting'
    case 'running':
      return 'running'
    case 'awaiting-approval':
      return 'awaiting-approval'
    case 'awaiting-input':
      return 'awaiting-input'
    case 'completed':
      return 'completed'
    case 'failed':
    case 'stopped':
      return 'failed'
  }
}

export function mapLedgerStateToCloudActiveStatus(
  state: LocalDispatchLedgerState
): 'starting' | 'running' | 'awaiting-approval' | 'awaiting-input' {
  switch (state) {
    case 'awaiting-approval':
      return 'awaiting-approval'
    case 'awaiting-input':
      return 'awaiting-input'
    case 'running':
      return 'running'
    case 'received':
    case 'materializing':
    case 'worker-starting':
    case 'completed':
    case 'failed':
    case 'cancelled':
    case 'revoked':
      return 'starting'
  }
}
