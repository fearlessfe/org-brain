import { createHmac } from 'node:crypto'
import {
  ExecutionAgentSchema,
  HostCapabilitiesSchema,
  LocalDispatchDiffStatsSchema,
  LocalDispatchGitDeliverySchema,
  LocalDispatchResultVisibilitySchema,
  LocalExecutionPreferredAgentSchema,
  RepositoryIdentityBindingSchema,
  type ProjectId
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { recordProjectChange } from '../project-notifications/project-changes.js'
import { DomainError, fail, failWithMessage } from './domain-error.js'
import { hostDigest } from './execution-access.js'
import { mapDispatchRevocationCode } from './execution-revocation.js'
import { assertBoundRepositoryIdentityUnchanged } from './local-dispatch-guards.js'
import {
  DISPATCH_LEASE_SECONDS,
  DISPATCH_REVOCATION_TIMEOUT_SECONDS,
  computeDispatchResultDigest,
  sanitizeDispatchSummary
} from './local-dispatch-proposal.js'
import {
  convergeTimedOutRevokedDispatches,
  createFollowUpModifyProposalFromInspect,
  recordLocalDispatchAuditEvent
} from './local-dispatches.js'

const id = z.string().uuid()
const worker = z.object({ workerId: id }).strict()

export const LocalDispatchHostActionSchema = z.discriminatedUnion('kind', [
  worker
    .extend({
      kind: z.literal('poll-dispatches'),
      capabilities: HostCapabilitiesSchema.optional(),
      activeDispatchIds: z.array(id).max(32).optional()
    })
    .strict(),
  worker
    .extend({
      kind: z.literal('reconcile-dispatch'),
      dispatchId: id,
      attemptId: id,
      localState: z.enum([
        'starting',
        'running',
        'awaiting-approval',
        'awaiting-input',
        'completed',
        'failed'
      ]),
      resolvedAgent: ExecutionAgentSchema.optional(),
      branchName: z.string().max(256).optional(),
      worktreeName: z.string().max(256).optional(),
      stageLabel: z.string().max(240).optional(),
      summary: z.string().max(16_000).optional(),
      diffStats: LocalDispatchDiffStatsSchema.optional(),
      errorMessage: z.string().max(1000).optional()
    })
    .strict(),
  worker
    .extend({
      kind: z.literal('heartbeat-dispatch'),
      dispatchId: id,
      attemptId: id,
      claimEpoch: z.number().int().positive()
    })
    .strict(),
  worker
    .extend({
      kind: z.literal('report-dispatch-progress'),
      dispatchId: id,
      attemptId: id,
      claimEpoch: z.number().int().positive(),
      status: z.enum(['starting', 'running', 'awaiting-approval', 'awaiting-input']),
      resolvedAgent: ExecutionAgentSchema.optional(),
      branchName: z.string().max(256).optional(),
      worktreeName: z.string().max(256).optional(),
      stageLabel: z.string().max(240).optional()
    })
    .strict(),
  worker
    .extend({
      kind: z.literal('complete-dispatch'),
      dispatchId: id,
      attemptId: id,
      claimEpoch: z.number().int().positive(),
      summary: z.string().trim().min(1).max(16_000),
      branchName: z.string().max(256).optional(),
      worktreeName: z.string().max(256).optional(),
      diffStats: LocalDispatchDiffStatsSchema.optional()
    })
    .strict(),
  worker
    .extend({
      kind: z.literal('fail-dispatch'),
      dispatchId: id,
      attemptId: id,
      claimEpoch: z.number().int().positive(),
      errorMessage: z.string().trim().min(1).max(1000)
    })
    .strict(),
  worker
    .extend({
      kind: z.literal('ack-dispatch-stop'),
      dispatchId: id,
      evidence: z.string().trim().min(1).max(4000)
    })
    .strict()
])

export type LocalDispatchHostAction = z.infer<typeof LocalDispatchHostActionSchema>

type HostActionContext = {
  token: string
  hostId: string
  hostSubject: string
  projectId: ProjectId
  hostCapabilities: unknown
}

export function isLocalDispatchHostActionKind(body: unknown): boolean {
  if (typeof body !== 'object' || body === null || !('kind' in body)) {
    return false
  }
  const kind = (body as { kind?: unknown }).kind
  return (
    kind === 'poll-dispatches' ||
    kind === 'reconcile-dispatch' ||
    kind === 'heartbeat-dispatch' ||
    kind === 'report-dispatch-progress' ||
    kind === 'complete-dispatch' ||
    kind === 'fail-dispatch' ||
    kind === 'ack-dispatch-stop'
  )
}

async function notifyConversationChange(client: PoolClient, projectId: ProjectId) {
  await recordProjectChange({ client, projectId, kind: 'conversation' })
}

async function isRequesterVisibleInRoom(
  client: PoolClient,
  projectId: string,
  conversationId: string,
  subject: string
): Promise<boolean> {
  const res = await client.query(
    `SELECT 1 FROM project_assistant.visible_room_members
     WHERE project_id = $1 AND conversation_id = $2 AND subject = $3`,
    [projectId, conversationId, subject]
  )
  return Boolean(res.rowCount)
}

function deriveContextToken(hostToken: string, attemptId: string, claimEpoch: number): string {
  return createHmac('sha256', hostToken)
    .update(`orca-local-dispatch-context:${attemptId}:${claimEpoch}`)
    .digest('hex')
}

async function markDispatchCompleted(
  client: PoolClient,
  input: {
    dispatchId: string
    attemptId: string
    summary: string
    branchName?: string
    worktreeName?: string
    diffStats?: z.infer<typeof LocalDispatchDiffStatsSchema>
  }
): Promise<string> {
  const sanitized = sanitizeDispatchSummary(input.summary, 16_000)
  const digest = computeDispatchResultDigest(sanitized)
  await client.query(
    `UPDATE project_assistant.local_dispatch_attempts
     SET status = 'completed',
         lease_expires_at = NULL,
         context_digest = NULL,
         summary_text = $2,
         branch_name = COALESCE($3, branch_name),
         worktree_name = COALESCE($4, worktree_name),
         updated_at = clock_timestamp()
     WHERE id = $1`,
    [input.attemptId, sanitized, input.branchName ?? null, input.worktreeName ?? null]
  )
  await client.query(
    `UPDATE project_assistant.local_agent_dispatches
     SET status = 'completed',
         summary_text = $2,
         result_digest = $3,
         diff_stats = COALESCE($4::jsonb, diff_stats),
         branch_name = COALESCE($5, branch_name),
         worktree_name = COALESCE($6, worktree_name),
         stage_label = NULL,
         updated_at = clock_timestamp()
     WHERE id = $1 AND active_attempt_id = $7`,
    [
      input.dispatchId,
      sanitized,
      digest,
      input.diffStats ? JSON.stringify(input.diffStats) : null,
      input.branchName ?? null,
      input.worktreeName ?? null,
      input.attemptId
    ]
  )
  return digest
}

async function markDispatchFailed(
  client: PoolClient,
  input: {
    dispatchId: string
    attemptId: string
    errorCode?: string
    errorMessage: string
    clearLease: boolean
    matchActiveAttempt: boolean
  }
): Promise<void> {
  const errorMessage = sanitizeDispatchSummary(input.errorMessage, 1000)
  await client.query(
    `UPDATE project_assistant.local_dispatch_attempts
     SET status = 'failed',
         lease_expires_at = CASE WHEN $4::boolean THEN NULL ELSE lease_expires_at END,
         context_digest = CASE WHEN $4::boolean THEN NULL ELSE context_digest END,
         error_code = COALESCE($2, error_code),
         error_message = $3,
         updated_at = clock_timestamp()
     WHERE id = $1`,
    [input.attemptId, input.errorCode ?? null, errorMessage, input.clearLease]
  )
  await client.query(
    `UPDATE project_assistant.local_agent_dispatches
     SET status = 'failed',
         error_code = COALESCE($2, error_code),
         error_message = $3,
         stage_label = CASE WHEN $4::boolean THEN NULL ELSE stage_label END,
         updated_at = clock_timestamp()
     WHERE id = $1 AND (NOT $5::boolean OR active_attempt_id = $6)`,
    [
      input.dispatchId,
      input.errorCode ?? null,
      errorMessage,
      input.clearLease,
      input.matchActiveAttempt,
      input.attemptId
    ]
  )
}

async function updateActiveDispatchState(
  client: PoolClient,
  input: {
    dispatchId: string
    attemptId: string
    status: 'starting' | 'running' | 'awaiting-approval' | 'awaiting-input'
    resolvedAgent?: z.infer<typeof ExecutionAgentSchema>
    branchName?: string
    worktreeName?: string
    stageLabel?: string
    claimEpoch?: number
    contextDigest?: string
  }
): Promise<void> {
  await client.query(
    `UPDATE project_assistant.local_dispatch_attempts
     SET status = $2,
         claim_epoch = COALESCE($3, claim_epoch),
         context_digest = COALESCE($4, context_digest),
         lease_expires_at = clock_timestamp() + make_interval(secs => $5),
         resolved_agent = COALESCE($6, resolved_agent),
         branch_name = COALESCE($7, branch_name),
         worktree_name = COALESCE($8, worktree_name),
         stage_label = COALESCE($9, stage_label),
         updated_at = clock_timestamp()
     WHERE id = $1`,
    [
      input.attemptId,
      input.status,
      input.claimEpoch ?? null,
      input.contextDigest ?? null,
      DISPATCH_LEASE_SECONDS,
      input.resolvedAgent ?? null,
      input.branchName ?? null,
      input.worktreeName ?? null,
      input.stageLabel ?? null
    ]
  )
  await client.query(
    `UPDATE project_assistant.local_agent_dispatches
     SET status = $2,
         resolved_agent = COALESCE($3, resolved_agent),
         branch_name = COALESCE($4, branch_name),
         worktree_name = COALESCE($5, worktree_name),
         stage_label = COALESCE($6, stage_label),
         updated_at = clock_timestamp()
     WHERE id = $1 AND active_attempt_id = $7`,
    [
      input.dispatchId,
      input.status,
      input.resolvedAgent ?? null,
      input.branchName ?? null,
      input.worktreeName ?? null,
      input.stageLabel ?? null,
      input.attemptId
    ]
  )
}

/** Restricted stop-ack channel for revoked/cancelled dispatches, permitted even after host/member/project revocation. */
export async function acknowledgeRevokedLocalDispatchStop(
  client: PoolClient,
  hostId: string,
  projectId: ProjectId,
  dispatchId: string,
  evidence: string
): Promise<boolean> {
  const sanitizedEvidence =
    sanitizeDispatchSummary(evidence, 1000) || 'Local host confirmed the task stopped.'
  const updated = await client.query<{ status: string }>(
    `UPDATE project_assistant.local_agent_dispatches
     SET revocation_stopped_at = COALESCE(revocation_stopped_at, clock_timestamp()),
         status = CASE
           WHEN status = 'cancelling' THEN 'cancelled'
           WHEN status = 'revoking' THEN 'revoked'
           ELSE status
         END,
         error_message = COALESCE(error_message, $3),
         updated_at = clock_timestamp()
     WHERE id = $1
       AND host_id = $2
       AND revoked_at IS NOT NULL
     RETURNING status`,
    [dispatchId, hostId, sanitizedEvidence]
  )
  if (!updated.rowCount) {
    return false
  }
  await client.query(
    `UPDATE project_assistant.local_dispatch_attempts
     SET revocation_stopped_at = COALESCE(revocation_stopped_at, clock_timestamp()),
         revoked_context_digest = COALESCE(context_digest, revoked_context_digest),
         context_digest = NULL,
         lease_expires_at = NULL,
         status = CASE
           WHEN status = 'cancelling' THEN 'cancelled'
           WHEN status = 'revoking' THEN 'revoked'
           ELSE status
         END,
         updated_at = clock_timestamp()
     WHERE dispatch_id = $1 AND host_id = $2`,
    [dispatchId, hostId]
  )
  await recordLocalDispatchAuditEvent(client, {
    projectId,
    dispatchId,
    actorSubject: null,
    action: 'stop-acked',
    details: { hostId, evidence: sanitizedEvidence.slice(0, 500) }
  })
  await notifyConversationChange(client, projectId)
  return true
}

async function collectHostRevokedDispatches(
  client: PoolClient,
  projectId: ProjectId,
  hostId: string,
  activeDispatchIds: readonly string[] = []
) {
  const convergedProjects = await convergeTimedOutRevokedDispatches(client, { hostId })
  if (convergedProjects.length > 0) {
    await notifyConversationChange(client, projectId)
  }
  const rows = await client.query<{ id: string; revocation_reason: string | null; status: string }>(
    `UPDATE project_assistant.local_agent_dispatches d
     SET revocation_delivered_at = COALESCE(d.revocation_delivered_at, clock_timestamp())
     WHERE d.host_id = $1
       AND d.revoked_at IS NOT NULL
       AND d.revocation_stopped_at IS NULL
       AND (
         d.revoked_at > clock_timestamp() - make_interval(secs => $3)
         OR d.id = ANY($2::uuid[])
       )
     RETURNING d.id, d.revocation_reason, d.status`,
    [hostId, [...activeDispatchIds], DISPATCH_REVOCATION_TIMEOUT_SECONDS]
  )
  return rows.rows.map((row) => ({
    dispatchId: row.id,
    code: mapDispatchRevocationCode({
      status: row.status,
      revocationReason: row.revocation_reason
    })
  }))
}

const ACTIVE_FENCED_ATTEMPT_STATUSES = new Set([
  'claimed',
  'starting',
  'running',
  'awaiting-approval',
  'awaiting-input'
])

async function verifyActiveDispatchAndFencedAttempt(
  client: PoolClient,
  input: {
    hostId: string
    hostSubject: string
    projectId: ProjectId
    dispatchId: string
    attemptId: string
    claimEpoch?: number
    mode: 'reconcile' | 'active'
  }
) {
  const row = (
    await client.query<{
      dispatch_status: string
      active_attempt_id: string | null
      conversation_id: string
      requested_by: string
      revoked_at: Date | string | null
      revocation_reason: string | null
      compound_modify_after_inspect: boolean
      action: 'inspect' | 'modify'
      attempt_status: string
      claim_epoch: number
      attempt_host_id: string
      lease_expired: boolean
    }>(
      `SELECT
         d.status AS dispatch_status,
         d.active_attempt_id,
         d.conversation_id,
         d.requested_by,
         d.revoked_at,
         d.revocation_reason,
         d.compound_modify_after_inspect,
         d.action,
         a.status AS attempt_status,
         a.claim_epoch,
         a.host_id AS attempt_host_id,
         (a.lease_expires_at IS NOT NULL AND a.lease_expires_at <= clock_timestamp()) AS lease_expired
       FROM project_assistant.local_agent_dispatches d
       JOIN project_assistant.local_dispatch_attempts a ON a.id = $3 AND a.dispatch_id = d.id
       WHERE d.id = $1 AND d.project_id = $2
       FOR UPDATE OF d, a`,
      [input.dispatchId, input.projectId, input.attemptId]
    )
  ).rows[0]
  if (!row || row.attempt_host_id !== input.hostId) fail('not-found')
  if (row.requested_by !== input.hostSubject) fail('forbidden')
  if (
    row.revoked_at !== null ||
    row.dispatch_status === 'revoking' ||
    row.dispatch_status === 'revoked' ||
    row.dispatch_status === 'cancelling' ||
    row.dispatch_status === 'cancelled'
  ) {
    const code = mapDispatchRevocationCode({
      status: row.dispatch_status,
      revocationReason: row.revocation_reason
    })
    if (code === 'cancelled') {
      failWithMessage('cancelled', 'Local dispatch cancelled by requester')
    }
    fail(code)
  }
  const roomVisible = await isRequesterVisibleInRoom(
    client,
    input.projectId,
    row.conversation_id,
    row.requested_by
  )
  if (!roomVisible) {
    await client.query(
      `SELECT project_assistant.revoke_active_executions('room-access-revoked', $1::uuid, $2::uuid, $3::uuid, NULL)`,
      [input.projectId, row.requested_by, row.conversation_id]
    )
    fail('room-access-revoked')
  }
  if (row.active_attempt_id !== input.attemptId) {
    failWithMessage('attempt-conflict', 'Attempt has been superseded by a newer attempt')
  }
  if (input.mode === 'reconcile') {
    if (
      (row.dispatch_status === 'completed' && row.attempt_status === 'completed') ||
      (row.dispatch_status === 'failed' && row.attempt_status === 'failed')
    ) {
      return row
    }
    if (
      row.attempt_status !== 'recovery-pending' &&
      !ACTIVE_FENCED_ATTEMPT_STATUSES.has(row.attempt_status)
    ) {
      failWithMessage(
        'attempt-conflict',
        `Attempt cannot be reconciled from status ${row.attempt_status}`
      )
    }
  } else {
    if (!ACTIVE_FENCED_ATTEMPT_STATUSES.has(row.attempt_status)) {
      failWithMessage(
        'attempt-conflict',
        `Attempt is in status ${row.attempt_status}; reconcile required`
      )
    }
    if (row.lease_expired) {
      failWithMessage('attempt-conflict', 'Attempt lease expired; reconcile required')
    }
    if (input.claimEpoch === undefined || Number(row.claim_epoch) !== input.claimEpoch) {
      failWithMessage('attempt-conflict', 'Fencing conflict: stale claimEpoch')
    }
  }
  return row
}

function chooseAgentForHost(
  preferredAgent: string,
  executionPolicy: 'read-only' | 'workspace-write',
  hostAgents: readonly string[]
): 'codex' | 'claude' | 'kimi' | 'pi' | null {
  const allowed =
    executionPolicy === 'read-only'
      ? (['claude', 'codex'] as const)
      : (['codex', 'claude', 'kimi', 'pi'] as const)
  if (preferredAgent !== 'auto') {
    return (allowed as readonly string[]).includes(preferredAgent) &&
      hostAgents.includes(preferredAgent)
      ? (preferredAgent as 'codex' | 'claude' | 'kimi' | 'pi')
      : null
  }
  for (const candidate of allowed) {
    if (hostAgents.includes(candidate)) {
      return candidate
    }
  }
  return null
}

async function handlePollDispatches(
  client: PoolClient,
  ctx: HostActionContext,
  action: Extract<LocalDispatchHostAction, { kind: 'poll-dispatches' }>
) {
  const { hostId, hostSubject, projectId, token } = ctx
  const revokedDispatches = await collectHostRevokedDispatches(
    client,
    projectId,
    hostId,
    action.activeDispatchIds
  )
  const abortSignal =
    revokedDispatches.length > 0
      ? {
          abortDispatchIds: revokedDispatches.map((item) => item.dispatchId),
          revokedDispatches
        }
      : {}

  const caps = HostCapabilitiesSchema.safeParse(action.capabilities ?? ctx.hostCapabilities)
  if (!caps.success || caps.data.dispatchProtocolV2 !== true) {
    return { dispatch: null, ...abortSignal }
  }

  const candidate = (
    await client.query<{
      dispatch_id: string
      attempt_id: string
      attempt_number: number
      claim_epoch: number
      conversation_id: string
      requested_by: string
      action: 'inspect' | 'modify'
      execution_policy: 'read-only' | 'workspace-write'
      preferred_agent: string
      repository_ids: string[]
      repository_keys: unknown
      project_name: string
      task_title: string
      task_prompt: string
      git_delivery: string
      result_visibility: string
      proposal_hash: string
    }>(
      `SELECT
         d.id AS dispatch_id,
         a.id AS attempt_id,
         a.attempt_number,
         a.claim_epoch,
         d.conversation_id,
         d.requested_by,
         d.action,
         d.execution_policy,
         d.preferred_agent,
         d.repository_ids,
         d.repository_keys,
         p.name AS project_name,
         d.task_title,
         d.task_prompt,
         d.git_delivery,
         d.result_visibility,
         d.proposal_hash
       FROM project_assistant.local_dispatch_attempts a
       JOIN project_assistant.local_agent_dispatches d ON d.id = a.dispatch_id
       JOIN project_assistant.projects p ON p.id = d.project_id
       WHERE a.host_id = $1
         AND d.project_id = $2
         AND d.active_attempt_id = a.id
         AND a.status = 'queued'
         AND d.status = 'queued'
         AND d.revoked_at IS NULL
       ORDER BY a.created_at ASC, a.id ASC
       LIMIT 1
       FOR UPDATE OF d, a SKIP LOCKED`,
      [hostId, projectId]
    )
  ).rows[0]

  if (!candidate) {
    return { dispatch: null, ...abortSignal }
  }

  if (
    candidate.requested_by !== hostSubject ||
    !(await isRequesterVisibleInRoom(
      client,
      projectId,
      candidate.conversation_id,
      candidate.requested_by
    ))
  ) {
    await client.query(
      `SELECT project_assistant.revoke_active_executions('room-access-revoked', $1::uuid, $2::uuid, $3::uuid, NULL)`,
      [projectId, candidate.requested_by, candidate.conversation_id]
    )
    await notifyConversationChange(client, projectId)
    const updatedRevoked = await collectHostRevokedDispatches(
      client,
      projectId,
      hostId,
      action.activeDispatchIds
    )
    return {
      dispatch: null,
      ...(updatedRevoked.length > 0
        ? {
            abortDispatchIds: updatedRevoked.map((r) => r.dispatchId),
            revokedDispatches: updatedRevoked
          }
        : {})
    }
  }

  const repositoryKeys = z.array(RepositoryIdentityBindingSchema).parse(candidate.repository_keys)
  try {
    await assertBoundRepositoryIdentityUnchanged(client, projectId, repositoryKeys, {
      storedProposalHash: candidate.proposal_hash,
      action: candidate.action,
      executionPolicy: candidate.execution_policy,
      repositoryIds: candidate.repository_ids,
      hostId,
      preferredAgent: LocalExecutionPreferredAgentSchema.parse(candidate.preferred_agent),
      taskTitle: candidate.task_title,
      taskPrompt: candidate.task_prompt,
      gitDelivery: LocalDispatchGitDeliverySchema.parse(candidate.git_delivery),
      resultVisibility: LocalDispatchResultVisibilitySchema.parse(candidate.result_visibility)
    })
  } catch (error) {
    if (error instanceof DomainError && error.detail.code === 'version-conflict') {
      await markDispatchFailed(client, {
        dispatchId: candidate.dispatch_id,
        attemptId: candidate.attempt_id,
        errorCode: 'version-conflict',
        errorMessage: 'Repository identity changed after proposal approval; dispatch invalidated.',
        clearLease: false,
        matchActiveAttempt: false
      })
      await notifyConversationChange(client, projectId)
      return { dispatch: null, ...abortSignal }
    }
    throw error
  }

  const readySet = new Set(caps.data.readyRepositoryIds ?? [])
  const missingReady = candidate.repository_ids.some((repoId) => !readySet.has(repoId))
  const resolvedAgent = chooseAgentForHost(
    candidate.preferred_agent,
    candidate.execution_policy,
    candidate.git_delivery === 'project-directory' && !action.capabilities?.projectWorkspace
      ? []
      : candidate.git_delivery !== 'local-worktree-only'
        ? (action.capabilities?.temporaryWorkspaceAgents ?? [])
        : caps.data.agents
  )
  if (missingReady || !resolvedAgent) {
    const reason = missingReady
      ? 'Target repository is not confirmed and ready on this host.'
      : `No compatible local agent (${candidate.execution_policy}) is available on this host.`
    await markDispatchFailed(client, {
      dispatchId: candidate.dispatch_id,
      attemptId: candidate.attempt_id,
      errorCode: 'unsupported-capability',
      errorMessage: reason,
      clearLease: false,
      matchActiveAttempt: false
    })
    await notifyConversationChange(client, projectId)
    return { dispatch: null, ...abortSignal }
  }

  const nextEpoch = Number(candidate.claim_epoch) + 1
  const contextToken = deriveContextToken(token, candidate.attempt_id, nextEpoch)

  await client.query(
    `UPDATE project_assistant.local_dispatch_attempts
     SET status = 'claimed',
         claim_epoch = $2,
         resolved_agent = $3,
         context_digest = $4,
         lease_expires_at = clock_timestamp() + make_interval(secs => $5),
         updated_at = clock_timestamp()
     WHERE id = $1`,
    [
      candidate.attempt_id,
      nextEpoch,
      resolvedAgent,
      hostDigest(contextToken),
      DISPATCH_LEASE_SECONDS
    ]
  )
  await client.query(
    `UPDATE project_assistant.local_agent_dispatches
     SET status = 'claimed',
         resolved_agent = $2,
         updated_at = clock_timestamp()
     WHERE id = $1`,
    [candidate.dispatch_id, resolvedAgent]
  )
  await recordLocalDispatchAuditEvent(client, {
    projectId,
    dispatchId: candidate.dispatch_id,
    actorSubject: hostSubject,
    action: 'claimed',
    details: { attemptId: candidate.attempt_id, claimEpoch: nextEpoch, resolvedAgent }
  })
  await notifyConversationChange(client, projectId)

  return {
    dispatch: {
      dispatchId: candidate.dispatch_id,
      attemptId: candidate.attempt_id,
      attemptNumber: candidate.attempt_number,
      claimEpoch: nextEpoch,
      leaseSeconds: DISPATCH_LEASE_SECONDS,
      action: candidate.action,
      executionPolicy: candidate.execution_policy,
      agent: resolvedAgent,
      repositoryId: candidate.repository_ids[0] ?? null,
      repositoryIds: candidate.repository_ids,
      ...(candidate.git_delivery === 'project-directory' && { projectName: candidate.project_name }),
      taskTitle: candidate.task_title,
      taskPrompt: candidate.task_prompt,
      gitDelivery: candidate.git_delivery,
      resultVisibility: candidate.result_visibility,
      contextToken
    },
    ...abortSignal
  }
}

async function handleReconcileDispatch(
  client: PoolClient,
  ctx: HostActionContext,
  action: Extract<LocalDispatchHostAction, { kind: 'reconcile-dispatch' }>
) {
  const { hostId, hostSubject, projectId, token } = ctx
  const verified = await verifyActiveDispatchAndFencedAttempt(client, {
    hostId,
    hostSubject,
    projectId,
    dispatchId: action.dispatchId,
    attemptId: action.attemptId,
    mode: 'reconcile'
  })
  if (verified.dispatch_status === 'completed' || verified.dispatch_status === 'failed') {
    return { ack: true, claimEpoch: verified.claim_epoch, settled: true }
  }
  if (action.localState === 'completed') {
    await markDispatchCompleted(client, {
      dispatchId: action.dispatchId,
      attemptId: action.attemptId,
      summary: action.summary?.trim() || 'Completed on local host.',
      branchName: action.branchName,
      worktreeName: action.worktreeName,
      diffStats: action.diffStats
    })
    if (verified.action === 'inspect' && verified.compound_modify_after_inspect) {
      await createFollowUpModifyProposalFromInspect(client, {
        projectId,
        inspectDispatchId: action.dispatchId,
        actorSubject: hostSubject
      })
    }
    await recordLocalDispatchAuditEvent(client, {
      projectId,
      dispatchId: action.dispatchId,
      actorSubject: hostSubject,
      action: 'reconciled',
      details: { outcome: 'completed' }
    })
    await notifyConversationChange(client, projectId)
    return { ack: true, claimEpoch: verified.claim_epoch, settled: true }
  }
  if (action.localState === 'failed') {
    await markDispatchFailed(client, {
      dispatchId: action.dispatchId,
      attemptId: action.attemptId,
      errorMessage: action.errorMessage?.trim() || 'Local worker exited while offline.',
      clearLease: true,
      matchActiveAttempt: true
    })
    await recordLocalDispatchAuditEvent(client, {
      projectId,
      dispatchId: action.dispatchId,
      actorSubject: hostSubject,
      action: 'reconciled',
      details: { outcome: 'failed' }
    })
    await notifyConversationChange(client, projectId)
    return { ack: true, claimEpoch: verified.claim_epoch, settled: true }
  }
  const nextEpoch = Number(verified.claim_epoch) + 1
  const contextToken = deriveContextToken(token, action.attemptId, nextEpoch)
  await updateActiveDispatchState(client, {
    dispatchId: action.dispatchId,
    attemptId: action.attemptId,
    status: action.localState,
    resolvedAgent: action.resolvedAgent,
    branchName: action.branchName,
    worktreeName: action.worktreeName,
    stageLabel: action.stageLabel,
    claimEpoch: nextEpoch,
    contextDigest: hostDigest(contextToken)
  })
  await recordLocalDispatchAuditEvent(client, {
    projectId,
    dispatchId: action.dispatchId,
    actorSubject: hostSubject,
    action: 'reconciled',
    details: { localState: action.localState, claimEpoch: nextEpoch }
  })
  await notifyConversationChange(client, projectId)
  return {
    ack: true,
    claimEpoch: nextEpoch,
    leaseSeconds: DISPATCH_LEASE_SECONDS,
    contextToken,
    settled: false
  }
}

async function handleHeartbeatDispatch(
  client: PoolClient,
  ctx: HostActionContext,
  action: Extract<LocalDispatchHostAction, { kind: 'heartbeat-dispatch' }>
) {
  await verifyActiveDispatchAndFencedAttempt(client, {
    hostId: ctx.hostId,
    hostSubject: ctx.hostSubject,
    projectId: ctx.projectId,
    dispatchId: action.dispatchId,
    attemptId: action.attemptId,
    claimEpoch: action.claimEpoch,
    mode: 'active'
  })
  await client.query(
    `UPDATE project_assistant.local_dispatch_attempts
     SET lease_expires_at = clock_timestamp() + make_interval(secs => $2),
         updated_at = clock_timestamp()
     WHERE id = $1`,
    [action.attemptId, DISPATCH_LEASE_SECONDS]
  )
  return { ack: true, leaseSeconds: DISPATCH_LEASE_SECONDS }
}

async function handleReportDispatchProgress(
  client: PoolClient,
  ctx: HostActionContext,
  action: Extract<LocalDispatchHostAction, { kind: 'report-dispatch-progress' }>
) {
  const verified = await verifyActiveDispatchAndFencedAttempt(client, {
    hostId: ctx.hostId,
    hostSubject: ctx.hostSubject,
    projectId: ctx.projectId,
    dispatchId: action.dispatchId,
    attemptId: action.attemptId,
    claimEpoch: action.claimEpoch,
    mode: 'active'
  })
  await updateActiveDispatchState(client, {
    dispatchId: action.dispatchId,
    attemptId: action.attemptId,
    status: action.status,
    resolvedAgent: action.resolvedAgent,
    branchName: action.branchName,
    worktreeName: action.worktreeName,
    stageLabel: action.stageLabel
  })
  if (verified.dispatch_status !== action.status || action.branchName || action.stageLabel) {
    await notifyConversationChange(client, ctx.projectId)
  }
  return { ack: true, leaseSeconds: DISPATCH_LEASE_SECONDS }
}

async function handleCompleteDispatch(
  client: PoolClient,
  ctx: HostActionContext,
  action: Extract<LocalDispatchHostAction, { kind: 'complete-dispatch' }>
) {
  const { hostId, hostSubject, projectId } = ctx
  const verified = await verifyActiveDispatchAndFencedAttempt(client, {
    hostId,
    hostSubject,
    projectId,
    dispatchId: action.dispatchId,
    attemptId: action.attemptId,
    claimEpoch: action.claimEpoch,
    mode: 'active'
  })
  const digest = await markDispatchCompleted(client, {
    dispatchId: action.dispatchId,
    attemptId: action.attemptId,
    summary: action.summary,
    branchName: action.branchName,
    worktreeName: action.worktreeName,
    diffStats: action.diffStats
  })
  await recordLocalDispatchAuditEvent(client, {
    projectId,
    dispatchId: action.dispatchId,
    actorSubject: hostSubject,
    action: 'completed',
    details: { attemptId: action.attemptId, resultDigest: digest }
  })
  let followUpDispatchId: string | null = null
  if (verified.action === 'inspect' && verified.compound_modify_after_inspect) {
    const followUp = await createFollowUpModifyProposalFromInspect(client, {
      projectId,
      inspectDispatchId: action.dispatchId,
      actorSubject: hostSubject
    })
    followUpDispatchId = followUp.id
  }
  await notifyConversationChange(client, projectId)
  return {
    ack: true,
    resultDigest: digest,
    ...(followUpDispatchId ? { followUpDispatchId } : {})
  }
}

async function handleFailDispatch(
  client: PoolClient,
  ctx: HostActionContext,
  action: Extract<LocalDispatchHostAction, { kind: 'fail-dispatch' }>
) {
  await verifyActiveDispatchAndFencedAttempt(client, {
    hostId: ctx.hostId,
    hostSubject: ctx.hostSubject,
    projectId: ctx.projectId,
    dispatchId: action.dispatchId,
    attemptId: action.attemptId,
    claimEpoch: action.claimEpoch,
    mode: 'active'
  })
  await markDispatchFailed(client, {
    dispatchId: action.dispatchId,
    attemptId: action.attemptId,
    errorMessage: action.errorMessage,
    clearLease: true,
    matchActiveAttempt: true
  })
  await recordLocalDispatchAuditEvent(client, {
    projectId: ctx.projectId,
    dispatchId: action.dispatchId,
    actorSubject: ctx.hostSubject,
    action: 'failed',
    details: { attemptId: action.attemptId }
  })
  await notifyConversationChange(client, ctx.projectId)
  return { ack: true }
}

export async function handleLocalDispatchHostAction(
  client: PoolClient,
  input: HostActionContext & { action: LocalDispatchHostAction }
) {
  switch (input.action.kind) {
    case 'poll-dispatches':
      return handlePollDispatches(client, input, input.action)
    case 'reconcile-dispatch':
      return handleReconcileDispatch(client, input, input.action)
    case 'heartbeat-dispatch':
      return handleHeartbeatDispatch(client, input, input.action)
    case 'report-dispatch-progress':
      return handleReportDispatchProgress(client, input, input.action)
    case 'complete-dispatch':
      return handleCompleteDispatch(client, input, input.action)
    case 'fail-dispatch':
      return handleFailDispatch(client, input, input.action)
    case 'ack-dispatch-stop':
      fail('invalid-input')
  }
}
