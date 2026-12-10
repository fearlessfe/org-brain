import { access } from 'node:fs/promises'
import path from 'node:path'
import type { TuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchModeReceipt as WorkerStartModeReceipt } from '../../../../../../../shared/agent-launch/contracts/agent-launch-intent'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { assertExternalDispatchKeyUnused } from '../../../../../orchestration/db/worker-dispatch/external-dispatch-key'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { lookAroundSupported } from '../../../../../../../shared/bots/bot-look-around'
import { parseWorkspaceKey } from '../../../../../../../shared/workspace/identity/workspace-scope'
import { runTaskFolderGit } from '../../../../../workspaces/task-folder/task-folder-git'

export type WorkerExecutionPolicy = 'read-only' | 'workspace-write'

export function isWorkerExecutionPolicyFeatureEnabled(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return (
    env.ORCA_WORKER_EXECUTION_POLICY_ENABLED !== '0' &&
    env.ORCA_WORKER_EXECUTION_POLICY_ENABLED !== 'false'
  )
}

function assertWorkerExecutionPolicyFeatureAllowed(params: {
  executionPolicy?: WorkerExecutionPolicy
  externalDispatchKey?: string
}): void {
  if (
    !isWorkerExecutionPolicyFeatureEnabled() &&
    (params.executionPolicy !== undefined || params.externalDispatchKey !== undefined)
  ) {
    throw new OrchestrationError(
      'capability_unsupported',
      'Worker executionPolicy and externalDispatchKey are disabled by ORCA_WORKER_EXECUTION_POLICY_ENABLED. No effects were applied.',
      { effectsApplied: false }
    )
  }
}

export function isReadOnlyExecutionPolicy(policy: WorkerExecutionPolicy | undefined): boolean {
  return policy === 'read-only'
}

export function assertReadOnlyWorkerInputsAllowed(params: {
  executionPolicy?: WorkerExecutionPolicy
  on?: string
  terminal?: string
}): void {
  if (!isReadOnlyExecutionPolicy(params.executionPolicy)) {
    return
  }
  if (params.on) {
    throw new OrchestrationError(
      'capability_unsupported',
      "executionPolicy 'read-only' is not supported with --on remote workers. No effects were applied.",
      { effectsApplied: false, executionPolicy: 'read-only' }
    )
  }
  if (params.terminal) {
    throw new OrchestrationError(
      'capability_unsupported',
      "executionPolicy 'read-only' cannot reuse an existing --terminal worker or chat because prior environment, MCP servers, and write permissions cannot be stripped safely. No effects were applied.",
      { effectsApplied: false, executionPolicy: 'read-only' }
    )
  }
}

export function assertReadOnlyAgentSupported(agent: TuiAgent | undefined): void {
  if (agent && lookAroundSupported(agent)) {
    return
  }
  throw new OrchestrationError(
    'capability_unsupported',
    `executionPolicy 'read-only' only supports enforced structured read-only agents (claude, codex); got ${agent ?? 'none'}. No effects were applied.`,
    { effectsApplied: false, executionPolicy: 'read-only', ...(agent ? { agent } : {}) }
  )
}

export function assertReadOnlyModeStructured(
  mode: WorkerStartModeReceipt,
  agent: TuiAgent | undefined
): void {
  if (mode.mode === 'structured') {
    return
  }
  throw new OrchestrationError(
    'capability_unsupported',
    `executionPolicy 'read-only' requires a structured chat session for ${agent ?? 'the worker'} and refuses terminal fallback (${mode.reason}: ${mode.detail}). No effects were applied.`,
    {
      effectsApplied: false,
      executionPolicy: 'read-only',
      ...(agent ? { agent } : {}),
      reason: mode.reason
    }
  )
}

export function effectiveWorkerSetup(
  params: { executionPolicy?: WorkerExecutionPolicy; setup?: 'run' | 'skip' | 'inherit' },
  createsWorktree: boolean
): 'run' | 'skip' | 'inherit' | undefined {
  if (createsWorktree && isReadOnlyExecutionPolicy(params.executionPolicy)) {
    return 'skip'
  }
  return params.setup
}

export function assertWorkerStartEntryInputs(params: {
  origin?: unknown
  on?: string
  terminal?: string
  executionPolicy?: WorkerExecutionPolicy
  externalDispatchKey?: string
}): void {
  assertWorkerExecutionPolicyFeatureAllowed(params)
  if (params.origin !== undefined && params.on) {
    throw new OrchestrationError(
      'invalid_argument',
      "--item can't be combined with --on: worker-start --item starts workers on this computer, where the item is. No effects were applied.",
      { effectsApplied: false }
    )
  }
  // Only the local worker_dispatches unique index dedupes the key; a remote start would bypass it.
  if (params.externalDispatchKey !== undefined && params.on) {
    throw new OrchestrationError(
      'capability_unsupported',
      'externalDispatchKey is not supported with --on remote workers. No effects were applied.',
      { effectsApplied: false }
    )
  }
  assertReadOnlyWorkerInputsAllowed(params)
}

/** A retry or follow-up of a read-only worker stays read-only unless the caller names a policy. */
export function withInheritedExecutionPolicy<
  T extends {
    executionPolicy?: WorkerExecutionPolicy
    retryOf?: string
    on?: string
    terminal?: string
  }
>(db: OrchestrationDb, params: T, followUpOf: string | undefined): T {
  const inherited = inheritExecutionPolicy(db, params, followUpOf ?? params.retryOf)
  assertWorkerExecutionPolicyFeatureAllowed(inherited)
  assertReadOnlyWorkerInputsAllowed(inherited)
  return inherited
}

function inheritExecutionPolicy<T extends { executionPolicy?: WorkerExecutionPolicy }>(
  db: OrchestrationDb,
  params: T,
  priorDispatchId: string | undefined
): T {
  if (params.executionPolicy || !priorDispatchId) {
    return params
  }
  const prior = db.getWorkerDispatch(priorDispatchId)
  if (!prior) {
    return params
  }
  let options: unknown
  try {
    options = JSON.parse(prior.start_options)
  } catch {
    return params
  }
  const readOnly =
    typeof options === 'object' &&
    options !== null &&
    'executionPolicy' in options &&
    options.executionPolicy === 'read-only'
  return readOnly ? { ...params, executionPolicy: 'read-only' } : params
}

export function assertLocalWorkerStartPreconditions(
  db: OrchestrationDb,
  params: {
    externalDispatchKey?: string
    executionPolicy?: WorkerExecutionPolicy
    on?: string
    terminal?: string
  }
): void {
  assertNoDuplicateExternalDispatchKey(db, params.externalDispatchKey)
  assertReadOnlyWorkerInputsAllowed(params)
}

export function applyReadOnlyWorkerParams<
  T extends { executionPolicy?: WorkerExecutionPolicy; setup?: 'run' | 'skip' | 'inherit' }
>(params: T, agent: TuiAgent | undefined, createsWorktree: boolean): T {
  if (!isReadOnlyExecutionPolicy(params.executionPolicy)) {
    return params
  }
  assertReadOnlyAgentSupported(agent)
  return createsWorktree ? { ...params, setup: 'skip' as const } : params
}

export function assertReadOnlyPreflightMode(
  params: { executionPolicy?: WorkerExecutionPolicy },
  mode: WorkerStartModeReceipt,
  agent: TuiAgent | undefined
): void {
  if (isReadOnlyExecutionPolicy(params.executionPolicy)) {
    assertReadOnlyModeStructured(mode, agent)
  }
}

export async function assertReadOnlyExistingWorkspaceAllowed(args: {
  runtime: Pick<OrcaRuntimeService, 'showManagedWorktree'>
  params: {
    executionPolicy?: WorkerExecutionPolicy
    allowExistingWorktreeReadOnly?: boolean
    externalDispatchKey?: string
  }
  createsWorktree: boolean
  resolvedWorktree: { id: string; repoId: string } | undefined
}): Promise<void> {
  if (
    !isReadOnlyExecutionPolicy(args.params.executionPolicy) ||
    args.createsWorktree ||
    args.params.allowExistingWorktreeReadOnly === true ||
    !args.resolvedWorktree
  ) {
    return
  }
  if (args.params.externalDispatchKey !== undefined) {
    throw new OrchestrationError(
      'invalid_argument',
      "External read-only dispatches must run in a clean temporary '--worktree new-detached' checkout unless allowExistingWorktreeReadOnly is explicitly enabled. No effects were applied.",
      { effectsApplied: false, executionPolicy: 'read-only' }
    )
  }
  const parsedWorkspace = parseWorkspaceKey(args.resolvedWorktree.id)
  if (parsedWorkspace?.type === 'folder') {
    throw new OrchestrationError(
      'invalid_argument',
      "executionPolicy 'read-only' on a non-Git folder workspace requires allowExistingWorktreeReadOnly: true. No effects were applied.",
      { effectsApplied: false, executionPolicy: 'read-only' }
    )
  }
  let worktreePath: string | undefined
  try {
    const managed = await args.runtime.showManagedWorktree(`id:${args.resolvedWorktree.id}`)
    worktreePath = managed?.path
  } catch {
    worktreePath = undefined
  }
  if (!worktreePath) {
    throw new OrchestrationError(
      'invalid_argument',
      "executionPolicy 'read-only' could not verify the existing workspace path; pass '--worktree new-detached' or allowExistingWorktreeReadOnly: true. No effects were applied.",
      { effectsApplied: false, executionPolicy: 'read-only' }
    )
  }
  const hasGit = await access(path.join(worktreePath, '.git')).then(
    () => true,
    () => false
  )
  if (!hasGit) {
    throw new OrchestrationError(
      'invalid_argument',
      "executionPolicy 'read-only' requires a verifiable Git worktree or allowExistingWorktreeReadOnly: true. No effects were applied.",
      { effectsApplied: false, executionPolicy: 'read-only' }
    )
  }
  let porcelain: string
  try {
    porcelain = (await runTaskFolderGit(worktreePath, ['status', '--porcelain=v1', '-uall'])).trim()
  } catch {
    throw new OrchestrationError(
      'invalid_argument',
      "executionPolicy 'read-only' could not verify Git working tree cleanliness; pass '--worktree new-detached' or allowExistingWorktreeReadOnly: true. No effects were applied.",
      { effectsApplied: false, executionPolicy: 'read-only' }
    )
  }
  if (porcelain.length > 0) {
    throw new OrchestrationError(
      'invalid_argument',
      "executionPolicy 'read-only' refuses to run in a dirty existing worktree unless allowExistingWorktreeReadOnly is true; pass '--worktree new-detached' to inspect a clean HEAD snapshot. No effects were applied.",
      { effectsApplied: false, executionPolicy: 'read-only' }
    )
  }
}

export const localReadOnlyPolicy = {
  assertPreconditions: assertLocalWorkerStartPreconditions,
  applyParams: applyReadOnlyWorkerParams,
  assertPreflightMode: assertReadOnlyPreflightMode,
  assertExistingWorkspaceAllowed: assertReadOnlyExistingWorkspaceAllowed,
  isHeadlessExternalCreate: (
    params: { externalDispatchKey?: string; repo?: string },
    requestedWorktree: string | undefined
  ): boolean =>
    params.externalDispatchKey !== undefined &&
    (requestedWorktree === 'new-top-level' || requestedWorktree === 'new-detached') &&
    Boolean(params.repo)
}

export function assertNoDuplicateExternalDispatchKey(
  db: OrchestrationDb,
  externalDispatchKey: string | undefined
): void {
  if (externalDispatchKey) {
    assertExternalDispatchKeyUnused(db, externalDispatchKey)
  }
}
