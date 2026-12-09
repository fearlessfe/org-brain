import type { TuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchModeReceipt as WorkerStartModeReceipt } from '../../../../../../../shared/agent-launch/contracts/agent-launch-intent'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { assertExternalDispatchKeyUnused } from '../../../../../orchestration/db/worker-dispatch/external-dispatch-key'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { lookAroundSupported } from '../../../../../../../shared/bots/bot-look-around'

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

export const localReadOnlyPolicy = {
  assertPreconditions: assertLocalWorkerStartPreconditions,
  applyParams: applyReadOnlyWorkerParams,
  assertPreflightMode: assertReadOnlyPreflightMode
}

export function assertNoDuplicateExternalDispatchKey(
  db: OrchestrationDb,
  externalDispatchKey: string | undefined
): void {
  if (externalDispatchKey) {
    assertExternalDispatchKeyUnused(db, externalDispatchKey)
  }
}
