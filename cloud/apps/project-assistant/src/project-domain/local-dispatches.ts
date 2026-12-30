import { randomUUID } from 'node:crypto'
import {
  ConversationIdSchema,
  ExecutionAgentSchema,
  LocalDispatchActionSchema,
  LocalDispatchDiffStatsSchema,
  LocalDispatchExecutionPolicySchema,
  LocalDispatchGitDeliverySchema,
  LocalDispatchOperations,
  LocalDispatchRecordSchema,
  LocalDispatchResultVisibilitySchema,
  LocalDispatchStatusSchema,
  LocalDispatchToolInputSchema,
  LocalDispatchToolResultSchema,
  LocalExecutionGrantSchema,
  LocalExecutionPreferredAgentSchema,
  RepositoryIdentityBindingSchema,
  TurnIdSchema,
  type ConversationId,
  type Identity,
  type LocalDispatchRecord,
  type LocalDispatchRevocationInfo,
  type LocalDispatchToolInput,
  type LocalDispatchToolResult,
  type LocalExecutionGrant,
  type OperationInput,
  type ProjectId,
  type TurnId
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import {
  isLocalDispatchV2Enabled,
  isMultiMemberExecutionEnabled
} from '../backend-runtime-configuration.js'
import { fail, failWithMessage, parseCommand } from './domain-error.js'
import { mapDispatchRevocationCode } from './execution-revocation.js'
import {
  assertBoundRepositoryIdentityUnchanged,
  assertDispatchQuotasAvailable,
  assertHostSupportsDispatchV2,
  resolveAndVerifyProjectRepositoryBindings
} from './local-dispatch-guards.js'
import {
  DISPATCH_REVOCATION_TIMEOUT_SECONDS,
  computeDispatchResultDigest,
  computeLocalDispatchProposalHash,
  sanitizeDispatchSummary
} from './local-dispatch-proposal.js'
import { withOperationReceipt } from './operation-receipts.js'
import { requireConversation, requireProjectMember } from './project-access.js'
import type { ProjectChangeRecorder } from './projects.js'

const DispatchRowSchema = z.object({
  id: z.string().uuid(),
  project_id: z.string().uuid(),
  conversation_id: z.string().uuid(),
  turn_id: z.string().uuid().nullable(),
  requested_by: z.string().uuid(),
  confirmed_by: z.string().uuid().nullable(),
  shared_by: z.string().uuid().nullable(),
  host_id: z.string().uuid(),
  host_label: z.string().nullable(),
  action: LocalDispatchActionSchema,
  execution_policy: LocalDispatchExecutionPolicySchema,
  preferred_agent: LocalExecutionPreferredAgentSchema,
  resolved_agent: ExecutionAgentSchema.nullable(),
  repository_ids: z.array(z.string().uuid()),
  repository_keys: z.array(RepositoryIdentityBindingSchema),
  task_title: z.string(),
  task_prompt: z.string(),
  uses_shared_room_context: z.boolean(),
  compound_modify_after_inspect: z.boolean(),
  inspect_source_dispatch_id: z.string().uuid().nullable(),
  follow_up_modify_dispatch_id: z.string().uuid().nullable(),
  git_delivery: LocalDispatchGitDeliverySchema,
  result_visibility: LocalDispatchResultVisibilitySchema,
  proposal_hash: z.string(),
  status: LocalDispatchStatusSchema,
  active_attempt_number: z.coerce.number().int().nonnegative(),
  active_attempt_id: z.string().uuid().nullable(),
  claim_epoch: z.coerce.number().int().nonnegative(),
  branch_name: z.string().nullable(),
  worktree_name: z.string().nullable(),
  stage_label: z.string().nullable(),
  summary_text: z.string().nullable(),
  result_digest: z.string().nullable(),
  diff_stats: LocalDispatchDiffStatsSchema.nullable(),
  error_code: z.string().nullable(),
  error_message: z.string().nullable(),
  revoked_at: z.union([z.date(), z.string()]).nullable(),
  revocation_reason: z.string().nullable(),
  revocation_stopped_at: z.union([z.date(), z.string()]).nullable(),
  created_at: z.union([z.date(), z.string()]),
  updated_at: z.union([z.date(), z.string()])
})

// Reads can precede the lease sweeper. Only the current, non-revoked attempt can enter recovery.
export const expiredDispatchLease = `d.revoked_at IS NULL AND a.revoked_at IS NULL
  AND a.id=d.active_attempt_id AND a.dispatch_id=d.id AND a.attempt_number=d.active_attempt_number
  AND d.status=a.status AND a.status IN ('claimed','starting','running','awaiting-approval','awaiting-input')
  AND a.lease_expires_at<=statement_timestamp()`

const DISPATCH_SELECT = `
  SELECT
    d.id,
    d.project_id,
    d.conversation_id,
    d.turn_id,
    d.requested_by,
    d.confirmed_by,
    d.shared_by,
    d.host_id,
    h.label AS host_label,
    d.action,
    d.execution_policy,
    d.preferred_agent,
    d.resolved_agent,
    d.repository_ids,
    d.repository_keys,
    d.task_title,
    d.task_prompt,
    d.uses_shared_room_context,
    d.compound_modify_after_inspect,
    d.inspect_source_dispatch_id,
    d.follow_up_modify_dispatch_id,
    d.git_delivery,
    d.result_visibility,
    d.proposal_hash,
    CASE WHEN ${expiredDispatchLease} THEN 'recovery-pending' ELSE d.status END AS status,
    d.active_attempt_number,
    d.active_attempt_id,
    COALESCE(a.claim_epoch, 0) AS claim_epoch,
    d.branch_name,
    d.worktree_name,
    d.stage_label,
    d.summary_text,
    d.result_digest,
    d.diff_stats,
    d.error_code,
    d.error_message,
    d.revoked_at,
    d.revocation_reason,
    d.revocation_stopped_at,
    d.created_at,
    d.updated_at
  FROM project_assistant.local_agent_dispatches d
  LEFT JOIN project_assistant.execution_hosts h ON h.id = d.host_id
  LEFT JOIN project_assistant.local_dispatch_attempts a ON a.id = d.active_attempt_id
`

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

export async function recordLocalDispatchAuditEvent(
  client: PoolClient,
  input: {
    projectId: string
    dispatchId: string
    actorSubject: string | null
    action:
      | 'created'
      | 'confirmed'
      | 'cancelled'
      | 'retried'
      | 'shared'
      | 'follow-up-proposed'
      | 'claimed'
      | 'reconciled'
      | 'completed'
      | 'failed'
      | 'revoked'
      | 'stop-acked'
    details?: Record<string, unknown>
  }
): Promise<void> {
  await client.query(
    `INSERT INTO project_assistant.local_dispatch_audit_events(id, project_id, dispatch_id, actor_subject, action, details)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [
      randomUUID(),
      input.projectId,
      input.dispatchId,
      input.actorSubject,
      input.action,
      JSON.stringify(input.details ?? {})
    ]
  )
}

export async function expireStaleDispatchLeasesToRecoveryPending(
  client: PoolClient,
  projectId?: string
): Promise<string[]> {
  const expired = await client.query<{ dispatch_id: string; project_id: string }>(
    `UPDATE project_assistant.local_dispatch_attempts a
     SET status = 'recovery-pending',
         lease_expires_at = NULL,
         updated_at = clock_timestamp()
     FROM project_assistant.local_agent_dispatches d
     WHERE d.id = a.dispatch_id
       AND d.active_attempt_id = a.id
       AND ($1::uuid IS NULL OR d.project_id = $1)
       AND a.status IN ('claimed', 'starting', 'running', 'awaiting-approval', 'awaiting-input')
       AND a.lease_expires_at IS NOT NULL
       AND a.lease_expires_at <= clock_timestamp()
     RETURNING a.dispatch_id, d.project_id`,
    [projectId ?? null]
  )
  if ((expired.rowCount ?? 0) > 0) {
    await client.query(
      `UPDATE project_assistant.local_agent_dispatches
       SET status = 'recovery-pending',
           updated_at = clock_timestamp()
       WHERE id = ANY($1::uuid[])
         AND status IN ('claimed', 'starting', 'running', 'awaiting-approval', 'awaiting-input')`,
      [expired.rows.map((r) => r.dispatch_id)]
    )
  }
  return [...new Set(expired.rows.map((r) => r.project_id))]
}

export async function convergeTimedOutRevokedDispatches(
  client: PoolClient,
  filter: { projectId?: string; hostId?: string }
): Promise<string[]> {
  const updated = await client.query<{ id: string; project_id: string }>(
    `UPDATE project_assistant.local_agent_dispatches d
     SET status = CASE WHEN d.status = 'cancelling' THEN 'cancelled' ELSE 'revoked' END,
         error_message = COALESCE(d.error_message, 'Revoked by service; local host stop confirmation timed out.'),
         updated_at = clock_timestamp()
     WHERE d.revoked_at IS NOT NULL
       AND d.revocation_stopped_at IS NULL
       AND d.status IN ('revoking', 'cancelling')
       AND d.revoked_at <= clock_timestamp() - make_interval(secs => $3)
       AND ($1::uuid IS NULL OR d.project_id = $1)
       AND ($2::uuid IS NULL OR d.host_id = $2)
     RETURNING d.id, d.project_id`,
    [filter.projectId ?? null, filter.hostId ?? null, DISPATCH_REVOCATION_TIMEOUT_SECONDS]
  )
  if ((updated.rowCount ?? 0) > 0) {
    await client.query(
      `UPDATE project_assistant.local_dispatch_attempts a
       SET status = CASE WHEN a.status = 'cancelling' THEN 'cancelled' ELSE 'revoked' END,
           lease_expires_at = NULL,
           updated_at = clock_timestamp()
       WHERE a.dispatch_id = ANY($1::uuid[])
         AND a.status IN ('revoking', 'cancelling')`,
      [updated.rows.map((r) => r.id)]
    )
  }
  return [...new Set(updated.rows.map((r) => r.project_id))]
}

export function projectDispatchForViewer(
  rawRow: Record<string, unknown>,
  viewerSubject: string
): LocalDispatchRecord {
  const row = DispatchRowSchema.parse(rawRow)
  const isRequester = row.requested_by === viewerSubject
  const hidePrivateInspect = row.result_visibility === 'requester-only' && !isRequester
  // Keep inspect-derived prompts and unconfirmed proposals private from other room members.
  const hideTaskPrompt =
    !isRequester &&
    (row.result_visibility === 'requester-only' ||
      row.inspect_source_dispatch_id !== null ||
      row.status === 'awaiting-confirmation')
  let revocation: LocalDispatchRevocationInfo | null = null
  if (
    row.revoked_at !== null ||
    row.status === 'revoking' ||
    row.status === 'revoked' ||
    row.status === 'cancelling' ||
    row.status === 'cancelled'
  ) {
    revocation = {
      code: mapDispatchRevocationCode({
        status: row.status,
        revocationReason: row.revocation_reason
      }),
      stopConfirmed: row.revocation_stopped_at !== null
    }
  }
  return LocalDispatchRecordSchema.parse({
    id: row.id,
    projectId: row.project_id,
    conversationId: row.conversation_id,
    turnId: row.turn_id,
    requestedBy: row.requested_by,
    confirmedBy: row.confirmed_by,
    sharedBy: row.shared_by,
    hostId: row.host_id,
    hostLabel: isRequester ? row.host_label : null,
    action: row.action,
    executionPolicy: row.execution_policy,
    preferredAgent: row.preferred_agent,
    resolvedAgent: row.resolved_agent,
    repositoryIds: row.repository_ids,
    repositories: row.repository_keys,
    taskTitle: row.task_title,
    taskPrompt: hideTaskPrompt ? null : row.task_prompt,
    usesSharedRoomContext: row.uses_shared_room_context,
    compoundModifyAfterInspect: row.compound_modify_after_inspect,
    inspectSourceDispatchId: row.inspect_source_dispatch_id,
    followUpModifyDispatchId: row.follow_up_modify_dispatch_id,
    gitDelivery: row.git_delivery,
    resultVisibility: row.result_visibility,
    proposalHash: row.proposal_hash,
    status: row.status,
    activeAttemptNumber: row.active_attempt_number,
    activeAttemptId: row.active_attempt_id,
    claimEpoch: row.claim_epoch,
    branchName: row.branch_name,
    worktreeName: row.worktree_name,
    stageLabel: hidePrivateInspect ? null : row.stage_label,
    summaryText: hidePrivateInspect ? null : row.summary_text,
    resultDigest: hidePrivateInspect ? null : row.result_digest,
    summaryRedactedForRoom: Boolean(hidePrivateInspect && row.summary_text),
    diffStats: hidePrivateInspect ? null : row.diff_stats,
    errorMessage: hidePrivateInspect ? null : row.error_message,
    revocation,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  })
}

export async function readLocalDispatchRecord(
  client: PoolClient,
  dispatchId: string,
  viewerSubject: string
): Promise<LocalDispatchRecord> {
  const res = await client.query<Record<string, unknown>>(`${DISPATCH_SELECT} WHERE d.id = $1`, [
    dispatchId
  ])
  if (!res.rows[0]) fail('not-found')
  return projectDispatchForViewer(res.rows[0], viewerSubject)
}

const temporaryRoomProposal = LocalDispatchToolInputSchema.extend({
  action: z.literal('modify'),
  repositoryIds: z.array(z.never()).length(0),
  compoundModifyAfterInspect: z.literal(false)
})

export async function createLocalDispatchFromTool(
  client: PoolClient,
  input: {
    projectId: ProjectId
    conversationId: ConversationId
    turnId: TurnId
    generationAttemptId: string
    toolCallId: string
    identity: Identity
    grant: LocalExecutionGrant
    rawProposal: LocalDispatchToolInput
    folderDelivery?: 'project-directory' | 'temporary-directory'
    /** Determined strictly by server based on actual routing input messages, never trusting model self-report. */
    usesSharedRoomContext: boolean
    recordChange?: ProjectChangeRecorder
  }
): Promise<LocalDispatchToolResult> {
  if (!isLocalDispatchV2Enabled()) fail('unsupported-capability')
  const grant = LocalExecutionGrantSchema.parse(input.grant)
  const proposal = (
    input.folderDelivery ? temporaryRoomProposal : LocalDispatchToolInputSchema
  ).parse(input.rawProposal)

  // Dedupe repeated model/network tool invocations for the same generation attempt + toolCallId.
  const existing = (
    await client.query<{
      id: string
      action: 'inspect' | 'modify'
      execution_policy: 'read-only' | 'workspace-write'
      status: string
      proposal_hash: string
      repository_ids: string[]
      result_visibility: 'requester-only' | 'shared-room'
    }>(
      `SELECT id, action, execution_policy, status, proposal_hash, repository_ids, result_visibility
       FROM project_assistant.local_agent_dispatches
       WHERE generation_attempt_id = $1 AND tool_call_id = $2`,
      [input.generationAttemptId, input.toolCallId]
    )
  ).rows[0]
  if (existing) {
    return LocalDispatchToolResultSchema.parse({
      kind: 'local-dispatch-receipt',
      dispatchId: existing.id,
      action: existing.action,
      executionPolicy: existing.execution_policy,
      status: existing.status === 'queued' ? 'queued' : 'awaiting-confirmation',
      proposalHash: existing.proposal_hash,
      repositoryId: existing.repository_ids[0] ?? null,
      resultVisibility: existing.result_visibility
    })
  }

  await requireConversation({
    client,
    identity: input.identity,
    conversationId: input.conversationId,
    write: true
  })
  if (!isMultiMemberExecutionEnabled()) {
    const proj = (
      await client.query<{ owner_subject: string }>(
        'SELECT owner_subject FROM project_assistant.projects WHERE id = $1',
        [input.projectId]
      )
    ).rows[0]
    if (proj?.owner_subject !== input.identity.subject) fail('forbidden')
  }

  if (proposal.hostId !== undefined && proposal.hostId !== grant.hostId) {
    failWithMessage('forbidden', 'Model proposal hostId does not match granted execution host')
  }
  if (grant.mode === 'inspect-only' && proposal.action === 'modify') {
    failWithMessage(
      'forbidden',
      'Modify proposals are forbidden when localExecutionGrant.mode is inspect-only'
    )
  }

  await assertHostSupportsDispatchV2(client, {
    projectId: input.projectId,
    hostId: grant.hostId,
    subject: input.identity.subject
  })

  const { bindings, projectStatus } = await resolveAndVerifyProjectRepositoryBindings(
    client,
    input.projectId,
    proposal.repositoryIds,
    grant.allowedRepositoryIds,
    input.folderDelivery
  )
  if (projectStatus === 'archived') fail('project-archived')

  // Compound diagnose-and-fix requests run an isolated read-only inspect first, then propose a new modify dispatch on completion (AC-7).
  const effectiveAction =
    proposal.action === 'modify' && proposal.compoundModifyAfterInspect
      ? 'inspect'
      : proposal.action
  const compoundModifyAfterInspect = Boolean(
    grant.mode === 'propose-modify' &&
    (proposal.compoundModifyAfterInspect ||
      (proposal.action === 'inspect' && proposal.compoundModifyAfterInspect))
  )
  const executionPolicy = effectiveAction === 'inspect' ? 'read-only' : 'workspace-write'
  const gitDelivery = input.folderDelivery ?? 'local-worktree-only'
  const resultVisibility =
    effectiveAction === 'inspect' ? ('requester-only' as const) : ('shared-room' as const)
  const taskTitle = sanitizeDispatchSummary(proposal.taskTitle, 200)
  const taskPrompt = sanitizeDispatchSummary(proposal.taskPrompt, 16_000)

  const proposalHash = computeLocalDispatchProposalHash({
    repositoryKeys: bindings,
    action: effectiveAction,
    executionPolicy,
    repositoryIds: proposal.repositoryIds,
    hostId: grant.hostId,
    preferredAgent: grant.preferredAgent,
    taskTitle,
    taskPrompt,
    gitDelivery,
    resultVisibility
  })

  // Mandatory confirmation gate (§4.3.2.3): ALL modify proposals and any inspect relying on shared room context require requester confirmation.
  const requiresConfirmation = effectiveAction === 'modify' || Boolean(input.usesSharedRoomContext)
  const initialStatus = requiresConfirmation ? 'awaiting-confirmation' : 'queued'

  if (initialStatus === 'queued') {
    await assertDispatchQuotasAvailable(client, {
      projectId: input.projectId,
      hostId: grant.hostId,
      subject: input.identity.subject
    })
  }

  const dispatchId = randomUUID()
  const attemptId = initialStatus === 'queued' ? randomUUID() : null

  await client.query(
    `INSERT INTO project_assistant.local_agent_dispatches(
       id, project_id, conversation_id, turn_id, generation_attempt_id, tool_call_id,
       requested_by, host_id, action, execution_policy, preferred_agent,
       repository_ids, repository_keys, task_title, task_prompt,
       uses_shared_room_context, compound_modify_after_inspect,
       git_delivery, result_visibility, proposal_hash, status,
       active_attempt_number, active_attempt_id
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8, $9, $10, $11,
       $12::uuid[], $13::jsonb, $14, $15,
       $16, $17,
       $18, $19, $20, $21,
       $22, $23
     )`,
    [
      dispatchId,
      input.projectId,
      input.conversationId,
      input.turnId,
      input.generationAttemptId,
      input.toolCallId,
      input.identity.subject,
      grant.hostId,
      effectiveAction,
      executionPolicy,
      grant.preferredAgent,
      proposal.repositoryIds,
      JSON.stringify(bindings),
      taskTitle,
      taskPrompt,
      input.usesSharedRoomContext,
      compoundModifyAfterInspect,
      gitDelivery,
      resultVisibility,
      proposalHash,
      initialStatus,
      attemptId ? 1 : 0,
      attemptId
    ]
  )

  if (attemptId) {
    await client.query(
      `INSERT INTO project_assistant.local_dispatch_attempts(
         id, dispatch_id, attempt_number, host_id, status
       ) VALUES ($1, $2, 1, $3, 'queued')`,
      [attemptId, dispatchId, grant.hostId]
    )
    await client.query(`SELECT pg_notify('orca_local_dispatch', $1)`, [
      JSON.stringify({
        kind: 'queued',
        dispatchId,
        hostId: grant.hostId,
        projectId: input.projectId
      })
    ])
  }

  await recordLocalDispatchAuditEvent(client, {
    projectId: input.projectId,
    dispatchId,
    actorSubject: input.identity.subject,
    action: 'created',
    details: {
      action: effectiveAction,
      status: initialStatus,
      usesSharedRoomContext: input.usesSharedRoomContext,
      proposalHash
    }
  })
  await input.recordChange?.({ client, projectId: input.projectId, kind: 'conversation' })

  return LocalDispatchToolResultSchema.parse({
    kind: 'local-dispatch-receipt',
    dispatchId,
    action: effectiveAction,
    executionPolicy,
    status: initialStatus,
    proposalHash,
    repositoryId: proposal.repositoryIds[0] ?? null,
    resultVisibility
  })
}

export async function listConversationLocalDispatches(
  client: PoolClient,
  identity: Identity,
  raw: OperationInput<'listConversationLocalDispatches'>
) {
  const command = parseCommand(LocalDispatchOperations.listConversationLocalDispatches.input, raw)
  await requireConversation({
    client,
    identity,
    conversationId: command.conversationId,
    lock: 'shared'
  })
  // Newest 200 wins; returned oldest-first so display order is stable once history exceeds the cap.
  const rows = await client.query<Record<string, unknown>>(
    `${DISPATCH_SELECT}
     WHERE d.project_id = $1 AND d.conversation_id = $2
     ORDER BY d.created_at DESC, d.id DESC
     LIMIT 200`,
    [command.projectId, command.conversationId]
  )
  return LocalDispatchOperations.listConversationLocalDispatches.output.parse({
    projectId: command.projectId,
    conversationId: command.conversationId,
    items: rows.rows.reverse().map((row) => projectDispatchForViewer(row, identity.subject))
  })
}

export async function getLocalDispatch(
  client: PoolClient,
  identity: Identity,
  raw: OperationInput<'getLocalDispatch'>
) {
  const command = parseCommand(LocalDispatchOperations.getLocalDispatch.input, raw)
  await requireProjectMember({
    client,
    identity,
    projectId: command.projectId,
    lock: 'shared'
  })
  const res = await client.query<Record<string, unknown>>(
    `${DISPATCH_SELECT} WHERE d.id = $1 AND d.project_id = $2`,
    [command.dispatchId, command.projectId]
  )
  const row = res.rows[0]
  if (!row) fail('not-found')
  const parsed = DispatchRowSchema.parse(row)
  await requireConversation({
    client,
    identity,
    conversationId: ConversationIdSchema.parse(parsed.conversation_id),
    lock: 'shared'
  })
  return LocalDispatchOperations.getLocalDispatch.output.parse({
    dispatch: projectDispatchForViewer(row, identity.subject)
  })
}

export async function confirmLocalDispatch(
  client: PoolClient,
  identity: Identity,
  raw: OperationInput<'confirmLocalDispatch'>,
  recordChange?: ProjectChangeRecorder
) {
  if (!isLocalDispatchV2Enabled()) fail('unsupported-capability')
  const command = parseCommand(LocalDispatchOperations.confirmLocalDispatch.input, raw)
  return withOperationReceipt({
    client,
    subject: identity.subject,
    requestId: command.requestId,
    operation: 'confirmLocalDispatch',
    payload: command,
    response: LocalDispatchOperations.confirmLocalDispatch.output,
    authorizeReplay: async (saved) => {
      if (saved.dispatch.requestedBy !== identity.subject) fail('forbidden')
      await requireConversation({
        client,
        identity,
        conversationId: saved.dispatch.conversationId,
        lock: 'shared'
      })
    },
    execute: async () => {
      const locked = (
        await client.query<Record<string, unknown>>(
          `SELECT * FROM project_assistant.local_agent_dispatches
           WHERE id = $1 AND project_id = $2 FOR UPDATE`,
          [command.dispatchId, command.projectId]
        )
      ).rows[0]
      if (!locked) fail('not-found')
      const requestedBy = String(locked.requested_by)
      const conversationId = ConversationIdSchema.parse(locked.conversation_id)
      await requireConversation({
        client,
        identity,
        conversationId,
        write: true
      })
      if (requestedBy !== identity.subject) fail('forbidden')
      if (String(locked.proposal_hash) !== command.expectedProposalHash) {
        failWithMessage('version-conflict', 'Proposal hash mismatch')
      }
      if (locked.status !== 'awaiting-confirmation') {
        failWithMessage(
          'attempt-conflict',
          `Dispatch cannot be confirmed from status ${String(locked.status)}`
        )
      }
      // Fail-closed backstop for dispatches a cancelled turn created (e.g. raced past turn revocation).
      if (locked.turn_id) {
        const cancelledTurn = await client.query(
          `SELECT 1 FROM project_assistant.turns t
           JOIN project_assistant.generation_attempts ga ON ga.id = t.current_attempt_id
           WHERE t.id = $1 AND ga.state->>'kind' = 'cancelled'`,
          [locked.turn_id]
        )
        if (cancelledTurn.rowCount) {
          failWithMessage(
            'attempt-conflict',
            'Dispatch cannot be confirmed after its turn was cancelled'
          )
        }
      }
      const repositoryKeys = z.array(RepositoryIdentityBindingSchema).parse(locked.repository_keys)
      await assertBoundRepositoryIdentityUnchanged(client, command.projectId, repositoryKeys, {
        storedProposalHash: String(locked.proposal_hash),
        action: LocalDispatchActionSchema.parse(locked.action),
        executionPolicy: LocalDispatchExecutionPolicySchema.parse(locked.execution_policy),
        repositoryIds: z.array(z.string().uuid()).parse(locked.repository_ids),
        hostId: String(locked.host_id),
        preferredAgent: LocalExecutionPreferredAgentSchema.parse(locked.preferred_agent),
        taskTitle: String(locked.task_title),
        taskPrompt: String(locked.task_prompt),
        gitDelivery: LocalDispatchGitDeliverySchema.parse(locked.git_delivery),
        resultVisibility: LocalDispatchResultVisibilitySchema.parse(locked.result_visibility)
      })
      await assertHostSupportsDispatchV2(client, {
        projectId: command.projectId,
        hostId: String(locked.host_id),
        subject: identity.subject
      })
      await assertDispatchQuotasAvailable(client, {
        projectId: command.projectId,
        hostId: String(locked.host_id),
        subject: identity.subject
      })

      const attemptNumber = Number(locked.active_attempt_number ?? 0) + 1
      const attemptId = randomUUID()
      await client.query(
        `UPDATE project_assistant.local_agent_dispatches
         SET status = 'queued',
             confirmed_by = $2,
             active_attempt_number = $3,
             active_attempt_id = $4,
             updated_at = clock_timestamp()
         WHERE id = $1`,
        [command.dispatchId, identity.subject, attemptNumber, attemptId]
      )
      await client.query(
        `INSERT INTO project_assistant.local_dispatch_attempts(
           id, dispatch_id, attempt_number, host_id, client_request_id, status
         ) VALUES ($1, $2, $3, $4, $5, 'queued')`,
        [attemptId, command.dispatchId, attemptNumber, String(locked.host_id), command.requestId]
      )
      await recordLocalDispatchAuditEvent(client, {
        projectId: command.projectId,
        dispatchId: command.dispatchId,
        actorSubject: identity.subject,
        action: 'confirmed',
        details: { expectedProposalHash: command.expectedProposalHash, attemptNumber }
      })
      await client.query(`SELECT pg_notify('orca_local_dispatch', $1)`, [
        JSON.stringify({
          kind: 'queued',
          dispatchId: command.dispatchId,
          hostId: String(locked.host_id),
          projectId: command.projectId
        })
      ])
      await recordChange?.({ client, projectId: command.projectId, kind: 'conversation' })
      return {
        dispatch: await readLocalDispatchRecord(client, command.dispatchId, identity.subject)
      }
    }
  })
}

export async function cancelLocalDispatch(
  client: PoolClient,
  identity: Identity,
  raw: OperationInput<'cancelLocalDispatch'>,
  recordChange?: ProjectChangeRecorder
) {
  if (!isLocalDispatchV2Enabled()) fail('unsupported-capability')
  const command = parseCommand(LocalDispatchOperations.cancelLocalDispatch.input, raw)
  return withOperationReceipt({
    client,
    subject: identity.subject,
    requestId: command.requestId,
    operation: 'cancelLocalDispatch',
    payload: command,
    response: LocalDispatchOperations.cancelLocalDispatch.output,
    authorizeReplay: async (saved) => {
      if (saved.dispatch.requestedBy !== identity.subject) fail('forbidden')
      await requireConversation({
        client,
        identity,
        conversationId: saved.dispatch.conversationId,
        lock: 'shared'
      })
    },
    execute: async () => {
      const locked = (
        await client.query<Record<string, unknown>>(
          `SELECT * FROM project_assistant.local_agent_dispatches
           WHERE id = $1 AND project_id = $2 FOR UPDATE`,
          [command.dispatchId, command.projectId]
        )
      ).rows[0]
      if (!locked) fail('not-found')
      await requireConversation({
        client,
        identity,
        conversationId: ConversationIdSchema.parse(locked.conversation_id),
        write: true
      })
      if (String(locked.requested_by) !== identity.subject) fail('forbidden')

      const currentStatus = String(locked.status)
      if (
        currentStatus === 'completed' ||
        currentStatus === 'failed' ||
        currentStatus === 'cancelled' ||
        currentStatus === 'revoked'
      ) {
        return {
          dispatch: await readLocalDispatchRecord(client, command.dispatchId, identity.subject)
        }
      }

      const unclaimed = currentStatus === 'awaiting-confirmation' || currentStatus === 'queued'
      const nextStatus = unclaimed ? 'cancelled' : 'cancelling'
      await client.query(
        `UPDATE project_assistant.local_agent_dispatches
         SET status = $2,
             revoked_at = COALESCE(revoked_at, clock_timestamp()),
             revocation_reason = COALESCE(revocation_reason, 'run-cancelled'),
             revocation_stopped_at = CASE WHEN $3::boolean THEN COALESCE(revocation_stopped_at, clock_timestamp()) ELSE revocation_stopped_at END,
             updated_at = clock_timestamp()
         WHERE id = $1`,
        [command.dispatchId, nextStatus, unclaimed]
      )
      await client.query(
        `UPDATE project_assistant.local_dispatch_attempts
         SET revoked_context_digest = COALESCE(context_digest, revoked_context_digest),
             context_digest = NULL,
             lease_expires_at = NULL,
             revoked_at = COALESCE(revoked_at, clock_timestamp()),
             revocation_stopped_at = CASE WHEN status = 'queued' THEN COALESCE(revocation_stopped_at, clock_timestamp()) ELSE revocation_stopped_at END,
             status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE 'cancelling' END,
             updated_at = clock_timestamp()
         WHERE dispatch_id = $1
           AND status IN ('queued', 'claimed', 'starting', 'running', 'awaiting-approval', 'awaiting-input', 'recovery-pending')`,
        [command.dispatchId]
      )
      await recordLocalDispatchAuditEvent(client, {
        projectId: command.projectId,
        dispatchId: command.dispatchId,
        actorSubject: identity.subject,
        action: 'cancelled',
        details: { previousStatus: currentStatus, nextStatus }
      })
      await client.query(`SELECT pg_notify('orca_local_dispatch', $1)`, [
        JSON.stringify({
          kind: 'cancelled',
          dispatchId: command.dispatchId,
          hostId: String(locked.host_id),
          projectId: command.projectId
        })
      ])
      await recordChange?.({ client, projectId: command.projectId, kind: 'conversation' })
      return {
        dispatch: await readLocalDispatchRecord(client, command.dispatchId, identity.subject)
      }
    }
  })
}

export async function retryLocalDispatch(
  client: PoolClient,
  identity: Identity,
  raw: OperationInput<'retryLocalDispatch'>,
  recordChange?: ProjectChangeRecorder
) {
  if (!isLocalDispatchV2Enabled()) fail('unsupported-capability')
  const command = parseCommand(LocalDispatchOperations.retryLocalDispatch.input, raw)
  return withOperationReceipt({
    client,
    subject: identity.subject,
    requestId: command.requestId,
    operation: 'retryLocalDispatch',
    payload: command,
    response: LocalDispatchOperations.retryLocalDispatch.output,
    authorizeReplay: async (saved) => {
      if (saved.dispatch.requestedBy !== identity.subject) fail('forbidden')
      await requireConversation({
        client,
        identity,
        conversationId: saved.dispatch.conversationId,
        lock: 'shared'
      })
    },
    execute: async () => {
      const locked = (
        await client.query<Record<string, unknown>>(
          `SELECT * FROM project_assistant.local_agent_dispatches
           WHERE id = $1 AND project_id = $2 FOR UPDATE`,
          [command.dispatchId, command.projectId]
        )
      ).rows[0]
      if (!locked) fail('not-found')
      await requireConversation({
        client,
        identity,
        conversationId: ConversationIdSchema.parse(locked.conversation_id),
        write: true
      })
      if (String(locked.requested_by) !== identity.subject) fail('forbidden')

      const currentStatus = String(locked.status)
      if (
        currentStatus !== 'failed' &&
        currentStatus !== 'cancelled' &&
        currentStatus !== 'recovery-pending'
      ) {
        failWithMessage(
          'attempt-conflict',
          `Dispatch cannot be retried from status ${currentStatus}`
        )
      }
      if (
        (currentStatus === 'cancelled' || currentStatus === 'recovery-pending') &&
        locked.revocation_stopped_at === null
      ) {
        failWithMessage(
          'attempt-conflict',
          'Cannot retry until the local host confirms the previous worker stopped; cancel the dispatch to force a stop and wait for its confirmation'
        )
      }
      // Fail-closed backstop for dispatches a cancelled turn created (mirrors confirmLocalDispatch).
      if (locked.turn_id) {
        const cancelledTurn = await client.query(
          `SELECT 1 FROM project_assistant.turns t
           JOIN project_assistant.generation_attempts ga ON ga.id = t.current_attempt_id
           WHERE t.id = $1 AND ga.state->>'kind' = 'cancelled'`,
          [locked.turn_id]
        )
        if (cancelledTurn.rowCount) {
          failWithMessage(
            'attempt-conflict',
            'Dispatch cannot be retried after its turn was cancelled'
          )
        }
      }
      const repositoryKeys = z.array(RepositoryIdentityBindingSchema).parse(locked.repository_keys)
      await assertBoundRepositoryIdentityUnchanged(client, command.projectId, repositoryKeys, {
        storedProposalHash: String(locked.proposal_hash),
        action: LocalDispatchActionSchema.parse(locked.action),
        executionPolicy: LocalDispatchExecutionPolicySchema.parse(locked.execution_policy),
        repositoryIds: z.array(z.string().uuid()).parse(locked.repository_ids),
        hostId: String(locked.host_id),
        preferredAgent: LocalExecutionPreferredAgentSchema.parse(locked.preferred_agent),
        taskTitle: String(locked.task_title),
        taskPrompt: String(locked.task_prompt),
        gitDelivery: LocalDispatchGitDeliverySchema.parse(locked.git_delivery),
        resultVisibility: LocalDispatchResultVisibilitySchema.parse(locked.result_visibility)
      })
      // A never-approved proposal returns to the confirmation gate; confirmation-exempt inspects retry normally.
      if (
        locked.confirmed_by === null &&
        (locked.action === 'modify' || locked.uses_shared_room_context === true)
      ) {
        await client.query(
          `UPDATE project_assistant.local_agent_dispatches
           SET status = 'awaiting-confirmation',
               error_code = NULL,
               error_message = NULL,
               revoked_at = NULL,
               revocation_reason = NULL,
               revocation_delivered_at = NULL,
               revocation_stopped_at = NULL,
               stage_label = NULL,
               updated_at = clock_timestamp()
           WHERE id = $1`,
          [command.dispatchId]
        )
        await recordLocalDispatchAuditEvent(client, {
          projectId: command.projectId,
          dispatchId: command.dispatchId,
          actorSubject: identity.subject,
          action: 'retried',
          details: { restoredToAwaitingConfirmation: true }
        })
        await recordChange?.({ client, projectId: command.projectId, kind: 'conversation' })
        return {
          dispatch: await readLocalDispatchRecord(client, command.dispatchId, identity.subject)
        }
      }
      await assertHostSupportsDispatchV2(client, {
        projectId: command.projectId,
        hostId: String(locked.host_id),
        subject: identity.subject
      })
      await assertDispatchQuotasAvailable(client, {
        projectId: command.projectId,
        hostId: String(locked.host_id),
        subject: identity.subject
      })

      await client.query(
        `UPDATE project_assistant.local_dispatch_attempts
         SET status = 'failed',
             lease_expires_at = NULL,
             revoked_context_digest = COALESCE(context_digest, revoked_context_digest),
             context_digest = NULL,
             error_message = COALESCE(error_message, 'Superseded by explicit user retry'),
             updated_at = clock_timestamp()
         WHERE dispatch_id = $1 AND status = 'recovery-pending'`,
        [command.dispatchId]
      )

      const nextAttemptNumber = Number(locked.active_attempt_number ?? 0) + 1
      const attemptId = randomUUID()
      await client.query(
        `INSERT INTO project_assistant.local_dispatch_attempts(
           id, dispatch_id, attempt_number, host_id, client_request_id, status
         ) VALUES ($1, $2, $3, $4, $5, 'queued')`,
        [
          attemptId,
          command.dispatchId,
          nextAttemptNumber,
          String(locked.host_id),
          command.requestId
        ]
      )
      await client.query(
        `UPDATE project_assistant.local_agent_dispatches
         SET status = 'queued',
             active_attempt_number = $2,
             active_attempt_id = $3,
             error_code = NULL,
             error_message = NULL,
             revoked_at = NULL,
             revocation_reason = NULL,
             revocation_delivered_at = NULL,
             revocation_stopped_at = NULL,
             stage_label = NULL,
             updated_at = clock_timestamp()
         WHERE id = $1`,
        [command.dispatchId, nextAttemptNumber, attemptId]
      )
      await recordLocalDispatchAuditEvent(client, {
        projectId: command.projectId,
        dispatchId: command.dispatchId,
        actorSubject: identity.subject,
        action: 'retried',
        details: { attemptNumber: nextAttemptNumber }
      })
      await client.query(`SELECT pg_notify('orca_local_dispatch', $1)`, [
        JSON.stringify({
          kind: 'queued',
          dispatchId: command.dispatchId,
          hostId: String(locked.host_id),
          projectId: command.projectId
        })
      ])
      await recordChange?.({ client, projectId: command.projectId, kind: 'conversation' })
      return {
        dispatch: await readLocalDispatchRecord(client, command.dispatchId, identity.subject)
      }
    }
  })
}

export async function shareLocalDispatchResult(
  client: PoolClient,
  identity: Identity,
  raw: OperationInput<'shareLocalDispatchResult'>,
  recordChange?: ProjectChangeRecorder
) {
  if (!isLocalDispatchV2Enabled()) fail('unsupported-capability')
  const command = parseCommand(LocalDispatchOperations.shareLocalDispatchResult.input, raw)
  return withOperationReceipt({
    client,
    subject: identity.subject,
    requestId: command.requestId,
    operation: 'shareLocalDispatchResult',
    payload: command,
    response: LocalDispatchOperations.shareLocalDispatchResult.output,
    authorizeReplay: async (saved) => {
      if (saved.dispatch.requestedBy !== identity.subject) fail('forbidden')
      await requireConversation({
        client,
        identity,
        conversationId: saved.dispatch.conversationId,
        lock: 'shared'
      })
    },
    execute: async () => {
      const locked = (
        await client.query<Record<string, unknown>>(
          `SELECT * FROM project_assistant.local_agent_dispatches
           WHERE id = $1 AND project_id = $2 FOR UPDATE`,
          [command.dispatchId, command.projectId]
        )
      ).rows[0]
      if (!locked) fail('not-found')
      await requireConversation({
        client,
        identity,
        conversationId: ConversationIdSchema.parse(locked.conversation_id),
        write: true
      })
      if (String(locked.requested_by) !== identity.subject) fail('forbidden')
      if (locked.status !== 'completed' || !locked.summary_text || !locked.result_digest) {
        failWithMessage(
          'attempt-conflict',
          'Only completed inspect results with a summary can be shared'
        )
      }
      if (String(locked.result_digest) !== command.expectedResultDigest) {
        failWithMessage('version-conflict', 'Result digest mismatch')
      }

      if (locked.result_visibility !== 'shared-room') {
        const sanitized = sanitizeDispatchSummary(String(locked.summary_text), 16_000)
        const digest = computeDispatchResultDigest(sanitized)
        await client.query(
          `UPDATE project_assistant.local_agent_dispatches
           SET result_visibility = 'shared-room',
               shared_by = $2,
               summary_text = $3,
               result_digest = $4,
               updated_at = clock_timestamp()
           WHERE id = $1`,
          [command.dispatchId, identity.subject, sanitized, digest]
        )
        await recordLocalDispatchAuditEvent(client, {
          projectId: command.projectId,
          dispatchId: command.dispatchId,
          actorSubject: identity.subject,
          action: 'shared',
          details: { resultDigest: digest }
        })
        await recordChange?.({ client, projectId: command.projectId, kind: 'conversation' })
      }
      return {
        dispatch: await readLocalDispatchRecord(client, command.dispatchId, identity.subject)
      }
    }
  })
}

export async function createFollowUpModifyProposalFromInspect(
  client: PoolClient,
  input: {
    projectId: ProjectId
    inspectDispatchId: string
    actorSubject: string
    taskTitle?: string
    taskPrompt?: string
    recordChange?: ProjectChangeRecorder
  }
): Promise<LocalDispatchRecord> {
  const inspectRow = (
    await client.query<Record<string, unknown>>(
      `SELECT * FROM project_assistant.local_agent_dispatches
       WHERE id = $1 AND project_id = $2 FOR UPDATE`,
      [input.inspectDispatchId, input.projectId]
    )
  ).rows[0]
  if (!inspectRow) fail('not-found')
  const inspect = DispatchRowSchema.extend({
    claim_epoch: z.coerce.number().int().nonnegative().default(0),
    host_label: z.string().nullable().default(null)
  }).parse({
    ...inspectRow,
    claim_epoch: 0,
    host_label: null
  })
  if (inspect.requested_by !== input.actorSubject) fail('forbidden')
  if (inspect.action !== 'inspect' || inspect.status !== 'completed') {
    failWithMessage('attempt-conflict', 'Source inspect dispatch must be completed first')
  }
  if (inspect.follow_up_modify_dispatch_id) {
    return readLocalDispatchRecord(client, inspect.follow_up_modify_dispatch_id, input.actorSubject)
  }

  const { bindings } = await resolveAndVerifyProjectRepositoryBindings(
    client,
    input.projectId,
    inspect.repository_ids
  )
  const title = sanitizeDispatchSummary(
    input.taskTitle?.trim() || `Apply fix: ${inspect.task_title}`,
    200
  )
  const diagnosisExcerpt = sanitizeDispatchSummary(inspect.summary_text ?? '', 8_000)
  const prompt = sanitizeDispatchSummary(
    input.taskPrompt?.trim() ||
      `${inspect.task_prompt}\n\nVerified read-only diagnosis summary:\n${diagnosisExcerpt}`,
    16_000
  )
  const proposalHash = computeLocalDispatchProposalHash({
    repositoryKeys: bindings,
    action: 'modify',
    executionPolicy: 'workspace-write',
    repositoryIds: inspect.repository_ids,
    hostId: inspect.host_id,
    preferredAgent: inspect.preferred_agent,
    taskTitle: title,
    taskPrompt: prompt,
    gitDelivery: 'local-worktree-only',
    resultVisibility: 'shared-room'
  })
  const followUpId = randomUUID()
  await client.query(
    `INSERT INTO project_assistant.local_agent_dispatches(
       id, project_id, conversation_id, turn_id,
       requested_by, host_id, action, execution_policy, preferred_agent,
       repository_ids, repository_keys, task_title, task_prompt,
       uses_shared_room_context, compound_modify_after_inspect,
       inspect_source_dispatch_id, git_delivery, result_visibility,
       proposal_hash, status, active_attempt_number, active_attempt_id
     ) VALUES (
       $1, $2, $3, $4,
       $5, $6, 'modify', 'workspace-write', $7,
       $8::uuid[], $9::jsonb, $10, $11,
       $12, false,
       $13, 'local-worktree-only', 'shared-room',
       $14, 'awaiting-confirmation', 0, NULL
     )`,
    [
      followUpId,
      input.projectId,
      inspect.conversation_id,
      inspect.turn_id,
      input.actorSubject,
      inspect.host_id,
      inspect.preferred_agent,
      inspect.repository_ids,
      JSON.stringify(bindings),
      title,
      prompt,
      inspect.uses_shared_room_context,
      inspect.id,
      proposalHash
    ]
  )
  await client.query(
    `UPDATE project_assistant.local_agent_dispatches
     SET follow_up_modify_dispatch_id = $2, updated_at = clock_timestamp()
     WHERE id = $1`,
    [inspect.id, followUpId]
  )
  await recordLocalDispatchAuditEvent(client, {
    projectId: input.projectId,
    dispatchId: followUpId,
    actorSubject: input.actorSubject,
    action: 'follow-up-proposed',
    details: { inspectSourceDispatchId: inspect.id, proposalHash }
  })
  await input.recordChange?.({ client, projectId: input.projectId, kind: 'conversation' })
  return readLocalDispatchRecord(client, followUpId, input.actorSubject)
}

export async function proposeFollowUpModifyDispatch(
  client: PoolClient,
  identity: Identity,
  raw: OperationInput<'proposeFollowUpModifyDispatch'>,
  recordChange?: ProjectChangeRecorder
) {
  if (!isLocalDispatchV2Enabled()) fail('unsupported-capability')
  const command = parseCommand(LocalDispatchOperations.proposeFollowUpModifyDispatch.input, raw)
  return withOperationReceipt({
    client,
    subject: identity.subject,
    requestId: command.requestId,
    operation: 'proposeFollowUpModifyDispatch',
    payload: command,
    response: LocalDispatchOperations.proposeFollowUpModifyDispatch.output,
    authorizeReplay: async (saved) => {
      if (saved.dispatch.requestedBy !== identity.subject) fail('forbidden')
      await requireConversation({
        client,
        identity,
        conversationId: saved.dispatch.conversationId,
        lock: 'shared'
      })
    },
    execute: async () => {
      const source = (
        await client.query<{ conversation_id: string; requested_by: string }>(
          'SELECT conversation_id, requested_by FROM project_assistant.local_agent_dispatches WHERE id = $1 AND project_id = $2',
          [command.inspectDispatchId, command.projectId]
        )
      ).rows[0]
      if (!source) fail('not-found')
      await requireConversation({
        client,
        identity,
        conversationId: ConversationIdSchema.parse(source.conversation_id),
        write: true
      })
      if (source.requested_by !== identity.subject) fail('forbidden')
      const dispatch = await createFollowUpModifyProposalFromInspect(client, {
        projectId: command.projectId,
        inspectDispatchId: command.inspectDispatchId,
        actorSubject: identity.subject,
        taskTitle: command.taskTitle,
        taskPrompt: command.taskPrompt,
        recordChange
      })
      return { dispatch }
    }
  })
}
