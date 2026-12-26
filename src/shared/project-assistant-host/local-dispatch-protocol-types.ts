import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import type { LocalDispatchDiffStatsLedger } from './local-dispatch-ledger'

export type LocalDispatchHostAuth = {
  endpoint: string
  token: string
  workerId: string
}

export const LocalDispatchClaimSchema = lazyZodSchema(() =>
  z.object({
    dispatchId: z.string().uuid(),
    attemptId: z.string().uuid(),
    attemptNumber: z.number().int().positive(),
    claimEpoch: z.number().int().nonnegative(),
    action: z.enum(['inspect', 'modify']),
    executionPolicy: z.enum(['read-only', 'workspace-write']),
    agent: z.enum(['codex', 'claude', 'kimi', 'pi']),
    repositoryId: z.string().uuid().nullable(),
    projectName: z.string().max(200).optional(),
    taskTitle: z.string(),
    taskPrompt: z.string(),
    gitDelivery: z.enum(['local-worktree-only', 'temporary-directory', 'project-directory']),
    resultVisibility: z.enum(['requester-only', 'shared-room'])
  })
)

export type LocalDispatchClaim = z.infer<typeof LocalDispatchClaimSchema>

export function validDispatchWorkspace(claim: LocalDispatchClaim): boolean {
  return claim.gitDelivery !== 'local-worktree-only'
    ? claim.repositoryId === null &&
        claim.action === 'modify' &&
        claim.executionPolicy === 'workspace-write' &&
        claim.agent !== 'pi'
    : claim.repositoryId !== null
}

export const ClaimedLocalDispatchPayloadSchema = lazyZodSchema(() =>
  LocalDispatchClaimSchema.extend({
    claimEpoch: z.number().int().positive(),
    leaseSeconds: z.number().int().positive(),
    repositoryIds: z.array(z.string().uuid()),
    contextToken: z.string().min(1)
  })
    .passthrough()
    .refine(validDispatchWorkspace)
    .refine((claim) =>
      claim.repositoryId === null
        ? claim.repositoryIds.length === 0
        : claim.repositoryIds.length === 1 && claim.repositoryIds[0] === claim.repositoryId
    )
)

export type ClaimedLocalDispatchPayload = z.infer<typeof ClaimedLocalDispatchPayloadSchema>

export const PollDispatchesPayloadSchema = lazyZodSchema(() =>
  z
    .object({
      dispatch: ClaimedLocalDispatchPayloadSchema.nullable(),
      abortDispatchIds: z.array(z.string().uuid()).optional(),
      revokedDispatches: z
        .array(
          z
            .object({
              dispatchId: z.string().uuid(),
              code: z.string().min(1)
            })
            .passthrough()
        )
        .optional()
    })
    .passthrough()
)

export const ReconcileDispatchPayloadSchema = lazyZodSchema(() =>
  z
    .object({
      ack: z.boolean(),
      claimEpoch: z.number().int().nonnegative(),
      settled: z.boolean(),
      leaseSeconds: z.number().int().positive().optional(),
      contextToken: z.string().optional()
    })
    .passthrough()
)

export type RevokedDispatchNotice = {
  dispatchId: string
  code: string
}

export type LocalDispatchTransportResponse<T> =
  | {
      kind: 'ok'
      data: T
      revokedDispatches: RevokedDispatchNotice[]
    }
  | { kind: 'attempt-conflict'; message: string }
  | { kind: 'dispatch-revoked'; dispatchIds: string[]; code: string; message: string }
  | { kind: 'host-revoked'; code: string; message: string; explicitRevocation: boolean }
  | { kind: 'unsupported' }
  | { kind: 'retry-error'; message: string }
  | { kind: 'aborted' }

export type LocalDispatchProtocolClient = {
  pollDispatches(input: {
    capabilities: {
      agents: string[]
      checkedAt: string
      rework?: boolean
      hostKind: 'desktop' | 'cli'
      dispatchProtocolV2: true
      readyRepositoryIds: string[]
      projectWorkspace?: true
      temporaryWorkspaceAgents?: string[]
    }
    activeDispatchIds: string[]
    signal: AbortSignal
  }): Promise<
    LocalDispatchTransportResponse<{
      dispatch: ClaimedLocalDispatchPayload | null
    }>
  >
  reconcileDispatch(input: {
    dispatchId: string
    attemptId: string
    localState:
      | 'starting'
      | 'running'
      | 'awaiting-approval'
      | 'awaiting-input'
      | 'completed'
      | 'failed'
    resolvedAgent?: 'codex' | 'claude' | 'kimi' | 'pi'
    branchName?: string | null
    worktreeName?: string | null
    stageLabel?: string | null
    summary?: string | null
    diffStats?: LocalDispatchDiffStatsLedger | null
    errorMessage?: string | null
    signal: AbortSignal
  }): Promise<LocalDispatchTransportResponse<z.infer<typeof ReconcileDispatchPayloadSchema>>>
  heartbeatDispatch(input: {
    dispatchId: string
    attemptId: string
    claimEpoch: number
    signal: AbortSignal
  }): Promise<LocalDispatchTransportResponse<{ ack: boolean }>>
  reportDispatchProgress(input: {
    dispatchId: string
    attemptId: string
    claimEpoch: number
    status: 'starting' | 'running' | 'awaiting-approval' | 'awaiting-input'
    resolvedAgent?: 'codex' | 'claude' | 'kimi' | 'pi'
    branchName?: string | null
    worktreeName?: string | null
    stageLabel?: string | null
    signal: AbortSignal
  }): Promise<LocalDispatchTransportResponse<{ ack: boolean }>>
  completeDispatch(input: {
    dispatchId: string
    attemptId: string
    claimEpoch: number
    summary: string
    branchName?: string | null
    worktreeName?: string | null
    diffStats?: LocalDispatchDiffStatsLedger | null
    signal: AbortSignal
  }): Promise<LocalDispatchTransportResponse<{ ack: boolean }>>
  failDispatch(input: {
    dispatchId: string
    attemptId: string
    claimEpoch: number
    errorMessage: string
    signal: AbortSignal
  }): Promise<LocalDispatchTransportResponse<{ ack: boolean }>>
  ackDispatchStop(input: {
    dispatchId: string
    code: string
    evidence?: string
    signal: AbortSignal
  }): Promise<LocalDispatchTransportResponse<{ ack: boolean }>>
}

export function readDispatchErrorCodeAndMessage(payload: unknown): {
  code: string | null
  message: string | null
} {
  if (typeof payload !== 'object' || payload === null) {
    return { code: null, message: null }
  }
  const root = Object.fromEntries(Object.entries(payload))
  const err =
    typeof root.error === 'object' && root.error !== null
      ? Object.fromEntries(Object.entries(root.error))
      : null
  const code =
    typeof err?.code === 'string' ? err.code : typeof root.code === 'string' ? root.code : null
  const message =
    typeof err?.message === 'string'
      ? err.message
      : typeof root.message === 'string'
        ? root.message
        : null
  return { code, message }
}

export function extractRevokedDispatches(
  payload: unknown,
  fallbackIds: readonly string[]
): RevokedDispatchNotice[] {
  const byId = new Map<string, string>()
  for (const id of fallbackIds) {
    byId.set(id, 'run-revoked')
  }
  if (typeof payload === 'object' && payload !== null) {
    const root = Object.fromEntries(Object.entries(payload))
    if (Array.isArray(root.abortDispatchIds)) {
      for (const id of root.abortDispatchIds) {
        if (typeof id === 'string' && id.length > 0 && !byId.has(id)) {
          byId.set(id, 'run-revoked')
        }
      }
    }
    if (Array.isArray(root.revokedDispatches)) {
      for (const item of root.revokedDispatches) {
        if (typeof item === 'object' && item !== null && 'dispatchId' in item) {
          const entry = Object.fromEntries(Object.entries(item))
          if (typeof entry.dispatchId === 'string') {
            byId.set(entry.dispatchId, typeof entry.code === 'string' ? entry.code : 'run-revoked')
          }
        }
      }
    }
  }
  return [...byId.entries()].map(([dispatchId, code]) => ({ dispatchId, code }))
}
