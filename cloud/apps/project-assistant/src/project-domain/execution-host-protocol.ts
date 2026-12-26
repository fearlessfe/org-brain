import { isDeepStrictEqual } from 'node:util'
import { createHmac } from 'node:crypto'
import {
  ParallelJobSchema,
  ParallelProgressSchema,
  parallelDocument,
  sectionLimit,
  type ParallelJob,
  type ParallelProgress,
  VerificationAgentSchema,
  AgentVerificationSchema,
  ExecutionAgentSchema,
  GitDeliverySchema,
  HostCapabilitiesSchema,
  IdentitySchema,
  PlanIdSchema,
  ProjectIdSchema,
  ReworkStartSchema,
  RoomCliAgentSchema,
  WorkActionSchema
} from '@orca-cloud/project-assistant-contract'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { recordProjectChange } from '../project-notifications/project-changes.js'
import { DomainError, domainResult, fail } from './domain-error.js'
import { readPlanWorkState, persistPlanWorkAction } from './plan-work.js'
import { activeAttempt, executionAccess, hostDigest } from './execution-access.js'
import {
  acknowledgeRevokedRunStop,
  collectHostRevokedRuns,
  mapRevocationReason
} from './execution-revocation.js'
import {
  LocalDispatchHostActionSchema,
  acknowledgeRevokedLocalDispatchStop,
  handleLocalDispatchHostAction,
  isLocalDispatchHostActionKind
} from './local-dispatch-host-protocol.js'

const id = z.string().uuid()
const worker = z.object({ workerId: id }).strict()
const hostAction = z.discriminatedUnion('kind', [
  worker
    .extend({ kind: z.literal('room-result'), runId: id, answer: z.string().min(1).max(48000) })
    .strict(),
  worker
    .extend({
      kind: z.literal('poll'),
      capabilities: HostCapabilitiesSchema.optional(),
      supportsParallel: z.literal(true).optional(),
      supportsVerification: z.literal(true).optional(),
      roomAgents: z.array(RoomCliAgentSchema).max(RoomCliAgentSchema.options.length).optional(),
      roomStageAgents: z
        .array(RoomCliAgentSchema)
        .max(RoomCliAgentSchema.options.length)
        .optional(),
      activeRunIds: z.array(id).max(32).optional()
    })
    .strict(),
  worker
    .extend({
      kind: z.literal('observe'),
      progress: ParallelProgressSchema.optional(),
      runId: id,
      verdict: z.enum(['live', 'unverifiable'])
    })
    .strict(),
  worker
    .extend({
      kind: z.literal('complete'),
      progress: ParallelProgressSchema.optional(),
      gitDelivery: GitDeliverySchema.optional(),
      verification: AgentVerificationSchema.optional(),
      runId: id,
      artifact: z.string().trim().min(1).max(4000),
      evidence: z.string().trim().min(1).max(4000)
    })
    .strict(),
  worker
    .extend({
      kind: z.literal('fail'),
      progress: ParallelProgressSchema.optional(),
      runId: id,
      evidence: z.string().trim().min(1).max(4000)
    })
    .strict()
])
const runRow = z.object({
  id,
  plan_id: PlanIdSchema,
  attempt: z.number(),
  agent: ExecutionAgentSchema,
  verifier: VerificationAgentSchema.nullable(),
  parallel_job: ParallelJobSchema.nullable(),
  actor: id,
  phase: z.string(),
  context_digest: z.string().nullable(),
  verdict: z.string(),
  rework_start: ReworkStartSchema.nullable(),
  git_delivery: GitDeliverySchema.nullable(),
  artifact: z.string().nullable(),
  evidence: z.string().nullable(),
  revocation_reason: z.string().nullable().optional(),
  revoked_at: z.unknown().nullable().optional()
})

function validateProgress(job: ParallelJob, progress: ParallelProgress) {
  if (progress.length !== job.plan.sections.length) fail('invalid-input')
  progress.forEach((item, i) => {
    const previous = job.progress[i]
    if (
      !previous ||
      (previous.state !== 'waiting' &&
        (item.state === 'waiting' ||
          previous.startedAt !== item.startedAt ||
          (previous.state !== 'running' && !isDeepStrictEqual(previous, item))))
    )
      fail('version-conflict')
    if (item.state === 'done' && item.text.length > sectionLimit(progress.length))
      fail('invalid-input')
    if (
      item.state !== 'waiting' &&
      job.plan.sections[i]?.dependsOn.some((n) => progress[n]?.state !== 'done')
    )
      fail('invalid-input')
  })
}

async function notify(client: PoolClient, projectId: z.infer<typeof ProjectIdSchema>) {
  await recordProjectChange({ client, projectId, kind: 'plan' })
}

async function isActorVisibleInPlanRoom(client: PoolClient, planId: string, actor: string) {
  const res = await client.query(
    `SELECT 1 FROM project_assistant.plans pl
     LEFT JOIN project_assistant.plan_work w ON w.plan_id = pl.id
     JOIN project_assistant.plan_versions v
       ON v.plan_id = pl.id AND v.version = COALESCE(w.version, pl.current_version)
     JOIN project_assistant.generation_attempts ga ON ga.id = v.attempt_id
     JOIN project_assistant.turns t ON t.id = ga.turn_id
     JOIN project_assistant.visible_room_members m
       ON m.conversation_id = t.conversation_id AND m.subject = $2
     WHERE pl.id = $1`,
    [planId, actor]
  )
  return Boolean(res.rowCount)
}

export function createExecutionHostProtocol(options: { pool: Pool; issuer: string }) {
  return async (token: string, body: unknown) =>
    domainResult(() =>
      domainTransaction(options.pool, async (client) => {
        const isV2DispatchAction = isLocalDispatchHostActionKind(body)
        const v2Parsed = isV2DispatchAction ? LocalDispatchHostActionSchema.safeParse(body) : null
        const v1Parsed = !isV2DispatchAction ? hostAction.safeParse(body) : null
        if ((v2Parsed && !v2Parsed.success) || (v1Parsed && !v1Parsed.success)) {
          fail('invalid-input')
        }
        const workerId = v2Parsed?.success
          ? v2Parsed.data.workerId
          : v1Parsed?.success
            ? v1Parsed.data.workerId
            : fail('invalid-input')
        const digest = hostDigest(token)
        const h = (
          await client.query<{
            id: string
            project_id: string
            subject: string
            revoked: boolean
            live: boolean
            capabilities: unknown
          }>(
            `SELECT id, project_id, subject, revoked, (expires_at > clock_timestamp()) AS live, capabilities
             FROM project_assistant.execution_hosts WHERE digest = $1`,
            [digest]
          )
        ).rows[0]
        if (!h || !h.live) fail('not-found')
        const projectId = ProjectIdSchema.parse(h.project_id)
        const scope = (
          await client.query<{ status: string; member_status: string | null }>(
            `SELECT p.status, pm.status AS member_status
             FROM project_assistant.projects p
             LEFT JOIN project_assistant.project_members pm
               ON pm.project_id = p.id AND pm.subject = $2
             WHERE p.id = $1 FOR UPDATE OF p`,
            [projectId, h.subject]
          )
        ).rows[0]
        if (!scope) fail('not-found')
        if (v2Parsed?.success && v2Parsed.data.kind === 'ack-dispatch-stop') {
          const stopped = await acknowledgeRevokedLocalDispatchStop(
            client,
            h.id,
            projectId,
            v2Parsed.data.dispatchId,
            v2Parsed.data.evidence
          )
          if (stopped) {
            if (!h.revoked && scope.member_status === 'active' && scope.status !== 'archived') {
              await client.query(
                'UPDATE project_assistant.execution_hosts SET last_seen = clock_timestamp() WHERE id = $1 AND NOT revoked',
                [h.id]
              )
            }
            return { ack: true }
          }
        }
        // Restricted stop-ack channel: accept `{ kind: 'fail' }` for already-revoked runs of this host even after revocation/archival.
        if (v1Parsed?.success && v1Parsed.data.kind === 'fail') {
          const stopped = await acknowledgeRevokedRunStop(
            client,
            h.id,
            v1Parsed.data.runId,
            v1Parsed.data.evidence
          )
          if (stopped) {
            if (!h.revoked && scope.member_status === 'active' && scope.status !== 'archived') {
              await client.query(
                'UPDATE project_assistant.execution_hosts SET last_seen = clock_timestamp() WHERE id = $1 AND NOT revoked',
                [h.id]
              )
            }
            if (stopped === 'execution-run') await notify(client, projectId)
            return { ack: true }
          }
        }
        if (scope.member_status !== 'active') fail('forbidden')
        if (h.revoked) fail('host-revoked')
        if (scope.status === 'archived') fail('project-archived')

        const hostOwner = IdentitySchema.parse({
          kind: 'project-assistant-user',
          issuer: options.issuer,
          subject: h.subject
        })
        const isPollLike =
          (v1Parsed?.success && v1Parsed.data.kind === 'poll') ||
          (v2Parsed?.success && v2Parsed.data.kind === 'poll-dispatches')
        const reportedCapabilities = v1Parsed?.success
          ? v1Parsed.data.kind === 'poll'
            ? (v1Parsed.data.capabilities ?? null)
            : null
          : v2Parsed?.success && v2Parsed.data.kind === 'poll-dispatches'
            ? (v2Parsed.data.capabilities ?? null)
            : null
        // Plan heartbeats alternate with dispatch polls, which alone advertise repository-free workspaces.
        if (v1Parsed?.success && reportedCapabilities?.dispatchProtocolV2) {
          const previous = HostCapabilitiesSchema.safeParse(h.capabilities)
          if (previous.success && previous.data.temporaryWorkspaceAgents) {
            reportedCapabilities.temporaryWorkspaceAgents = previous.data.temporaryWorkspaceAgents
            reportedCapabilities.projectWorkspace = previous.data.projectWorkspace
          }
        }
        const reportedRoomAgents =
          v1Parsed?.success && v1Parsed.data.kind === 'poll'
            ? (v1Parsed.data.roomStageAgents ?? null)
            : null
        const bind = await client.query(
          `UPDATE project_assistant.execution_hosts SET worker_id=$2,last_seen=clock_timestamp(),
      room_stage_seen=CASE WHEN $3 AND $5::text[] IS NOT NULL THEN clock_timestamp() ELSE room_stage_seen END,
      room_stage_agents=CASE WHEN $3 AND $5::text[] IS NOT NULL THEN $5::text[] ELSE room_stage_agents END,
      supports_parallel=COALESCE($7::boolean,supports_parallel),
      supports_verification=COALESCE($6::boolean,supports_verification),
      capabilities=CASE WHEN $3 AND $4::jsonb IS NOT NULL THEN $4::jsonb ELSE capabilities END
    WHERE digest=$1 AND NOT revoked AND expires_at>clock_timestamp() AND (worker_id IS NULL OR worker_id=$2)`,
          [
            digest,
            workerId,
            isPollLike,
            reportedCapabilities,
            reportedRoomAgents,
            v1Parsed?.success && v1Parsed.data.kind === 'poll'
              ? !!v1Parsed.data.supportsVerification
              : null,
            v1Parsed?.success && v1Parsed.data.kind === 'poll'
              ? !!v1Parsed.data.supportsParallel
              : null
          ]
        )
        if (!bind.rowCount) fail('not-found')
        if (v2Parsed?.success) {
          return handleLocalDispatchHostAction(client, {
            token,
            hostId: h.id,
            hostSubject: h.subject,
            projectId,
            hostCapabilities: reportedCapabilities ?? h.capabilities,
            action: v2Parsed.data
          })
        }
        const action = v1Parsed!.data
        if (action.kind === 'poll') {
          const { revokedRuns, convergedRunCount } = await collectHostRevokedRuns(
            client,
            h.id,
            action.activeRunIds
          )
          if (convergedRunCount > 0) await notify(client, projectId)
          const revocationSignal =
            revokedRuns.length > 0
              ? { abortRunIds: revokedRuns.map((item) => item.runId), revokedRuns }
              : {}
          // A stale attempt never occupies the head of this host's queue.
          const rows = await client.query(
            `SELECT r.* FROM project_assistant.execution_runs r JOIN project_assistant.plan_work w ON w.plan_id=r.plan_id
       WHERE r.host_id=$1 AND r.phase IN ('queued','claimed','running') AND (r.phase='queued' OR r.context_digest IS NOT NULL)
       AND w.stage='in-progress' AND r.attempt=(
        SELECT max(revision) FROM project_assistant.plan_work_events WHERE plan_id=w.plan_id AND action->>'kind'='start')
       ORDER BY r.created_at,r.id LIMIT 1`,
            [h.id]
          )
          if (!rows.rows[0]) {
            return { job: null, ...revocationSignal }
          }
          const r = runRow.parse(rows.rows[0])
          if (
            (r.parallel_job && !action.supportsParallel) ||
            (r.verifier &&
              (!action.supportsVerification ||
                !action.capabilities?.agents.includes(r.agent) ||
                !action.capabilities.agents.includes(r.verifier))) ||
            (r.rework_start && !action.capabilities?.rework) ||
            (r.agent === 'pi' && !action.capabilities?.agents.includes('pi'))
          ) {
            await client.query(
              "UPDATE project_assistant.execution_runs SET phase='failed', verdict='unverifiable', evidence='This host no longer advertises the capability required for this task.', context_digest=NULL WHERE id=$1",
              [r.id]
            )
            await notify(client, projectId)
            return { job: null, ...revocationSignal }
          }
          const actor = IdentitySchema.parse({ ...hostOwner, subject: r.actor })
          try {
            if (r.actor !== h.subject) fail('forbidden')
            await executionAccess(client, actor, r.plan_id, true)
          } catch (error) {
            if (
              !(error instanceof DomainError) ||
              (error.detail.code !== 'not-found' && error.detail.code !== 'forbidden')
            )
              throw error
            await client.query(
              "UPDATE project_assistant.execution_runs SET phase='failed',verdict='unverifiable',context_digest=NULL,evidence='Dispatch authorization withdrawn' WHERE id=$1",
              [r.id]
            )
            await notify(client, projectId)
            return { job: null, ...revocationSignal }
          }
          const contextToken = createHmac('sha256', token)
            .update('orca-run-context:' + r.id)
            .digest('hex')
          if (r.phase === 'queued') {
            await client.query(
              "UPDATE project_assistant.execution_runs SET phase='claimed',verdict='live',last_observed=clock_timestamp(),context_digest=$2 WHERE id=$1",
              [r.id, hostDigest(contextToken)]
            )
            await notify(client, projectId)
          }
          return {
            job: {
              runId: r.id,
              agent: r.agent,
              ...(r.parallel_job && { parallel: r.parallel_job }),
              ...(r.verifier && { verifier: r.verifier }),
              contextToken,
              supportsGitDelivery: true,
              supportsDeliverySnapshot: true,
              ...(r.rework_start && { start: r.rework_start })
            },
            ...revocationSignal
          }
        }
        if ('answer' in action) fail('unsupported-capability')
        const row = (
          await client.query(
            'SELECT * FROM project_assistant.execution_runs WHERE id=$1 AND host_id=$2',
            [action.runId, h.id]
          )
        ).rows[0]
        if (!row) fail('not-found')
        const r = runRow.parse(row)
        if (r.revocation_reason || r.revoked_at) fail(mapRevocationReason(r.revocation_reason))
        if (r.actor !== h.subject) fail('forbidden')
        if (!(await isActorVisibleInPlanRoom(client, r.plan_id, r.actor)))
          fail('room-access-revoked')
        const actor = IdentitySchema.parse({ ...hostOwner, subject: r.actor })
        const { project, plan } = await executionAccess(client, actor, r.plan_id, true)
        const job = r.parallel_job
        if (action.progress) {
          if (!job) fail('invalid-input')
          validateProgress(job, action.progress)
        }
        if (action.kind === 'complete') {
          if (
            job &&
            (!action.progress ||
              action.progress.some((item) => item.state !== 'done') ||
              action.artifact !== parallelDocument(job.plan, action.progress) ||
              action.gitDelivery)
          )
            fail('invalid-input')
          if ((action.verification?.agent ?? null) !== r.verifier) fail('invalid-input')
          if (action.verification) {
            const evidence = `[${job ? 'codex + claude' : r.agent}] ${action.evidence}\n\n[${action.verification.agent}] ${action.verification.findings}`
            if (evidence.length > 4000) fail('invalid-input')
            action.evidence = evidence
          }
        }
        if (r.phase === 'failed' || r.phase === 'submitted') {
          if (
            (action.kind === 'complete' &&
              r.phase === 'submitted' &&
              r.artifact === action.artifact &&
              r.evidence === action.evidence &&
              isDeepStrictEqual(r.git_delivery, action.gitDelivery ?? null)) ||
            (action.kind === 'fail' && r.phase === 'failed' && r.evidence === action.evidence)
          )
            return { ack: true }
          fail('version-conflict')
        }
        if (
          !r.context_digest ||
          r.phase === 'queued' ||
          (await activeAttempt(client, r.plan_id))?.attempt !== r.attempt
        )
          fail('version-conflict')
        if (job && action.progress && !isDeepStrictEqual(job.progress, action.progress)) {
          await client.query(
            'UPDATE project_assistant.execution_runs SET parallel_job=$2 WHERE id=$1',
            [r.id, { plan: job.plan, progress: action.progress }]
          )
        }
        if (action.kind === 'observe') {
          const phase = action.verdict === 'live' ? 'running' : r.phase
          await client.query(
            'UPDATE project_assistant.execution_runs SET phase=$2,verdict=$3,last_observed=clock_timestamp() WHERE id=$1',
            [r.id, phase, action.verdict]
          )
          if (phase !== r.phase || r.verdict !== action.verdict) await notify(client, projectId)
          return { ack: true }
        }
        if (action.kind === 'fail') {
          await client.query(
            "UPDATE project_assistant.execution_runs SET phase='failed',verdict='exited',evidence=$2,last_observed=clock_timestamp(),context_digest=NULL WHERE id=$1",
            [r.id, action.evidence]
          )
          await notify(client, projectId)
          return { ack: true }
        }
        const state = await readPlanWorkState(client, r.plan_id)
        const result = await persistPlanWorkAction(client, state, {
          planId: r.plan_id,
          version: state.version,
          currentVersion: plan.currentVersion,
          actor: actor.subject,
          projectId,
          contextVersion: project.contextVersion,
          action: WorkActionSchema.parse({
            kind: 'submit',
            artifact: action.artifact,
            evidence: action.evidence
          })
        })
        await client.query(
          "UPDATE project_assistant.execution_runs SET phase='submitted',verdict='exited',artifact=$2,evidence=$3,submission_revision=$4,git_delivery=$5,last_observed=clock_timestamp(),context_digest=NULL WHERE id=$1",
          [r.id, action.artifact, action.evidence, result.revision, action.gitDelivery ?? null]
        )
        return { ack: true }
      })
    )
}
