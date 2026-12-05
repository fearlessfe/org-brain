import { pollRoomCli, settleRoomCli } from './room-cli-runs.js'
import { RoomCliAgentSchema } from '@orca-cloud/project-assistant-contract'
import { isDeepStrictEqual } from 'node:util'
import { createHmac } from 'node:crypto'
import {
  ReworkStartSchema,
  GitDeliverySchema,
  HostCapabilitiesSchema,
  ExecutionAgentSchema,
  IdentitySchema,
  PlanIdSchema,
  ProjectIdSchema,
  WorkActionSchema
} from '@orca-cloud/project-assistant-contract'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { recordProjectChange } from '../project-notifications/project-changes.js'
import { DomainError, domainResult, fail } from './domain-error.js'
import { readPlanWorkState, persistPlanWorkAction } from './plan-work.js'
import { requireProject } from './project-access.js'
import { activeAttempt, executionAccess, hostDigest } from './execution-access.js'

const id = z.string().uuid()
const worker = z.object({ workerId: id }).strict()
const hostAction = z.discriminatedUnion('kind', [
  worker
    .extend({
      kind: z.literal('room-result'),
      runId: id,
      answer: z.string().min(1).max(48000)
    })
    .strict(),
  worker
    .extend({
      kind: z.literal('poll'),
      capabilities: HostCapabilitiesSchema.optional(),
      roomAgents: z.array(RoomCliAgentSchema).max(3).optional(),
      roomStageAgents: z.array(RoomCliAgentSchema).max(3).optional()
    })
    .strict(),
  worker
    .extend({ kind: z.literal('observe'), runId: id, verdict: z.enum(['live', 'unverifiable']) })
    .strict(),
  worker
    .extend({
      kind: z.literal('complete'),
      gitDelivery: GitDeliverySchema.optional(),
      runId: id,
      artifact: z.string().trim().min(1).max(4000),
      evidence: z.string().trim().min(1).max(4000)
    })
    .strict(),
  worker
    .extend({ kind: z.literal('fail'), runId: id, evidence: z.string().trim().min(1).max(4000) })
    .strict()
])
const runRow = z.object({
  id,
  plan_id: PlanIdSchema,
  attempt: z.number(),
  agent: ExecutionAgentSchema,
  actor: id,
  phase: z.string(),
  context_digest: z.string().nullable(),
  verdict: z.string(),
  rework_start: ReworkStartSchema.nullable(),
  git_delivery: GitDeliverySchema.nullable(),
  artifact: z.string().nullable(),
  evidence: z.string().nullable()
})
async function notify(client: PoolClient, projectId: z.infer<typeof ProjectIdSchema>) {
  await recordProjectChange({ client, projectId, kind: 'plan' })
}
export function createExecutionHostProtocol(options: { pool: Pool; issuer: string }) {
  return async (token: string, body: unknown) =>
    domainResult(() =>
      domainTransaction(options.pool, async (client) => {
        const command = hostAction.safeParse(body)
        if (!command.success) fail('invalid-input')
        const action = command.data
        const digest = hostDigest(token)
        const h = (
          await client.query(
            'SELECT id,project_id,subject FROM project_assistant.execution_hosts WHERE digest=$1 AND NOT revoked AND expires_at>clock_timestamp()',
            [digest]
          )
        ).rows[0]
        if (!h) fail('not-found')
        const projectId = ProjectIdSchema.parse(h.project_id)
        const owner = IdentitySchema.parse({
          kind: 'project-assistant-user',
          issuer: options.issuer,
          subject: h.subject
        })
        const project = await requireProject({ client, identity: owner, projectId, write: true })
        if (project.owner !== owner.subject) fail('not-found')
        const bind = await client.query(
          `UPDATE project_assistant.execution_hosts SET worker_id=$2,last_seen=clock_timestamp(),
      room_stage_seen=CASE WHEN $3 AND $5::text[] IS NOT NULL THEN clock_timestamp() ELSE room_stage_seen END, room_stage_agents=CASE WHEN $3 THEN $5::text[] ELSE room_stage_agents END, capabilities=CASE WHEN $3 THEN $4::jsonb ELSE capabilities END
    WHERE digest=$1 AND NOT revoked AND expires_at>clock_timestamp() AND (worker_id IS NULL OR worker_id=$2)`,
          [
            digest,
            action.workerId,
            action.kind === 'poll',
            action.kind === 'poll' ? (action.capabilities ?? null) : null,
            action.kind === 'poll' ? (action.roomStageAgents ?? null) : null
          ]
        )
        if (!bind.rowCount) fail('not-found')
        if (action.kind === 'poll') {
          const activeRoom =
            action.roomStageAgents && (await pollRoomCli(client, h.id, token, true))
          if (activeRoom) return { job: activeRoom }
          // A stale attempt never occupies the head of this host's queue.
          const rows = await client.query(
            `SELECT r.* FROM project_assistant.execution_runs r JOIN project_assistant.plan_work w ON w.plan_id=r.plan_id
       WHERE r.host_id=$1 AND r.phase IN ('queued','claimed','running') AND (r.phase='queued' OR r.context_digest IS NOT NULL)
       AND w.stage='in-progress' AND r.attempt=(
        SELECT max(revision) FROM project_assistant.plan_work_events WHERE plan_id=w.plan_id AND action->>'kind'='start')
       ORDER BY r.created_at,r.id LIMIT 1`,
            [h.id]
          )
          if (!rows.rows[0])
            return {
              job: action.roomStageAgents ? await pollRoomCli(client, h.id, token, false) : null
            }
          const r = runRow.parse(rows.rows[0])
          if (
            (r.rework_start && !action.capabilities?.rework) ||
            (r.agent === 'pi' && !action.capabilities?.agents.includes('pi'))
          ) {
            await client.query(
              "UPDATE project_assistant.execution_runs SET phase='failed', verdict='unverifiable', evidence='This host no longer advertises the capability required for this task.', context_digest=NULL WHERE id=$1",
              [r.id]
            )
            await notify(client, projectId)
            return { job: null }
          }
          const actor = IdentitySchema.parse({ ...owner, subject: r.actor })
          try {
            await executionAccess(client, actor, r.plan_id, true)
          } catch (error) {
            if (!(error instanceof DomainError) || error.detail.code !== 'not-found') throw error
            await client.query(
              "UPDATE project_assistant.execution_runs SET phase='failed',verdict='unverifiable',context_digest=NULL,evidence='Dispatch authorization withdrawn' WHERE id=$1",
              [r.id]
            )
            await notify(client, projectId)
            return { job: null }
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
              contextToken,
              supportsGitDelivery: true,
              supportsDeliverySnapshot: true,
              ...(r.rework_start && { start: r.rework_start })
            }
          }
        }
        if (await settleRoomCli(client, h.id, action)) return { ack: true }
        if ('answer' in action) fail('not-found')
        const row = (
          await client.query(
            'SELECT * FROM project_assistant.execution_runs WHERE id=$1 AND host_id=$2',
            [action.runId, h.id]
          )
        ).rows[0]
        if (!row) fail('not-found')
        const r = runRow.parse(row)
        const actor = IdentitySchema.parse({ ...owner, subject: r.actor })
        const { plan } = await executionAccess(client, actor, r.plan_id, true)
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
