import { isDeepStrictEqual } from 'node:util'
import { checkoutDefaults, previousCheckout, resolveDispatchCheckout } from './dispatch-checkout.js'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  API_PREFIX,
  ProjectExecutionOperations as ops,
  type Identity,
  type ProjectId
} from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'
import type { Pool, PoolClient } from 'pg'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { recordProjectChange } from '../project-notifications/project-changes.js'
import { domainResult, fail } from './domain-error.js'
import { requireProject } from './project-access.js'
import { activeAttempt, executionAccess, hostDigest } from './execution-access.js'
import { withOperationReceipt } from './operation-receipts.js'
import { createExecutionHostProtocol } from './execution-host-protocol.js'
import { roomOfPlanVersion } from './plan-roles.js'

type Input<K extends keyof typeof ops> = {
  identity: Identity
  input: z.input<(typeof ops)[K]['input']>
}
export function createProjectExecution(options: { pool: Pool; issuer: string }) {
  const tx = <T>(run: (client: PoolClient) => Promise<T>) =>
    domainResult(() => domainTransaction(options.pool, run))
  async function owner(client: PoolClient, identity: Identity, projectId: ProjectId) {
    const project = await requireProject({ client, identity, projectId, write: true })
    if (project.owner !== identity.subject) fail('not-found')
  }
  return {
    host: createExecutionHostProtocol(options),
    pairExecutionHost: ({ identity, input: raw }: Input<'pairExecutionHost'>) =>
      tx(async (client) => {
        const input = ops.pairExecutionHost.input.parse(raw)
        await owner(client, identity, input.projectId)
        const hostId = randomUUID(),
          token = randomBytes(32).toString('hex')
        await client.query(
          `INSERT INTO project_assistant.execution_hosts(id,project_id,subject,label,digest,expires_at)
        VALUES($1,$2,$3,$4,$5,clock_timestamp()+interval '30 days')`,
          [hostId, input.projectId, identity.subject, input.label, hostDigest(token)]
        )
        await recordProjectChange({ client, projectId: input.projectId, kind: 'plan' })
        return { hostId, token, endpoint: API_PREFIX + '/execution-host' }
      }),
    revokeExecutionHost: ({ identity, input: raw }: Input<'revokeExecutionHost'>) =>
      tx(async (client) => {
        const input = ops.revokeExecutionHost.input.parse(raw)
        await owner(client, identity, input.projectId)
        const result = await client.query(
          'UPDATE project_assistant.execution_hosts SET revoked=true WHERE id=$1 AND project_id=$2',
          [input.hostId, input.projectId]
        )
        if (!result.rowCount) fail('not-found')
        await client.query(
          "UPDATE project_assistant.execution_runs SET phase='failed',evidence='Host revoked before pickup' WHERE host_id=$1 AND phase='queued'",
          [input.hostId]
        )
        await recordProjectChange({ client, projectId: input.projectId, kind: 'plan' })
        return { revoked: true as const }
      }),
    listExecutionHosts: ({ identity, input: raw }: Input<'listExecutionHosts'>) =>
      tx(async (client) => {
        const input = ops.listExecutionHosts.input.parse(raw)
        await requireProject({ client, identity, projectId: input.projectId, lock: 'shared' })
        const stageSelect = input.workerIds
          ? `,CASE WHEN room_stage_seen>clock_timestamp()-interval '30 seconds' THEN room_stage_agents ELSE NULL END AS "roomStageAgents"`
          : ''
        const result = await client.query(
          `SELECT id,label,to_char(last_seen AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "lastSeen"${input.includeCapabilities ? (input.includeRework ? ',capabilities' : ", capabilities - 'rework' AS capabilities") : ''}${stageSelect}
        FROM project_assistant.execution_hosts WHERE project_id=$1 AND NOT revoked AND expires_at>clock_timestamp() AND ($2::uuid[] IS NULL OR (worker_id=ANY($2) AND last_seen>clock_timestamp()-interval '30 seconds')) ORDER BY label,id`,
          [input.projectId, input.workerIds ?? null]
        )
        return ops.listExecutionHosts.output.parse({
          hosts: result.rows,
          ...(input.includeCapabilities && { canReassign: true })
        })
      }),
    setPlanCheckout: ({ identity, input: raw }: Input<'setPlanCheckout'>) =>
      tx(async (client) => {
        const input = ops.setPlanCheckout.input.parse(raw)
        const { project } = await executionAccess(client, identity, input.planId, true)
        return withOperationReceipt({
          client,
          subject: identity.subject,
          requestId: input.requestId,
          operation: 'setPlanCheckout',
          payload: input,
          response: ops.setPlanCheckout.output,
          authorizeReplay: async () => {},
          execute: async () => {
            const changed = await client.query(
              'UPDATE project_assistant.plans SET checkout=$2 WHERE id=$1 AND checkout IS NOT DISTINCT FROM $3::jsonb',
              [input.planId, input.checkout, input.expected]
            )
            if (!changed.rowCount) fail('version-conflict')
            await recordProjectChange({ client, projectId: project.id, kind: 'plan' })
            return { saved: true as const }
          }
        })
      }),
    dispatchPlanExecution: ({ identity, input: raw }: Input<'dispatchPlanExecution'>) =>
      tx(async (client) => {
        const input = ops.dispatchPlanExecution.input.parse(raw)
        const { project } = await executionAccess(client, identity, input.planId, true)
        return withOperationReceipt({
          client,
          subject: identity.subject,
          requestId: input.requestId,
          operation: 'dispatchPlanExecution',
          payload: input,
          response: ops.dispatchPlanExecution.output,
          authorizeReplay: async () => {},
          execute: async () => {
            const work = await activeAttempt(client, input.planId)
            if (!work || work.revision !== input.expectedRevision)
              fail('version-conflict', work?.revision)
            const host = await client.query(
              `SELECT (capabilities IS NULL AND $3 <> 'pi') OR (capabilities->'agents') ? $3 AS supported, capabilities->>'rework'='true' AS rework
                 FROM project_assistant.execution_hosts
                 WHERE id=$1 AND project_id=$2 AND NOT revoked AND expires_at>clock_timestamp()`,
              [input.hostId, project.id, input.agent]
            )
            if (!host.rowCount) fail('not-found')
            const old = (
              await client.query(
                `SELECT id,host_id,agent,checkout,rework_start FROM project_assistant.execution_runs WHERE plan_id=$1 AND attempt=$2 AND phase<>'failed'`,
                [input.planId, work.attempt]
              )
            ).rows[0]
            if (input.replaceRunId) {
              if (old?.id !== input.replaceRunId) fail('version-conflict', work.revision)
              const ended = await client.query(
                `UPDATE project_assistant.execution_runs r SET phase='failed',verdict='unverifiable',
                   evidence='Reassigned by the executor',context_digest=NULL
                 FROM project_assistant.execution_hosts h WHERE r.id=$1 AND r.host_id=h.id
                   AND (r.phase='queued' OR (r.phase IN ('claimed','running') AND
                     (r.verdict='unverifiable' OR h.revoked OR h.expires_at<=clock_timestamp()
                      OR r.last_observed<clock_timestamp()-interval '30 seconds')))`,
                [input.replaceRunId]
              )
              if (!ended.rowCount) fail('version-conflict', work.revision)
            } else if (old) {
              if (
                old.host_id !== input.hostId ||
                old.agent !== input.agent ||
                (input.checkout && !isDeepStrictEqual(old.checkout, input.checkout)) ||
                (input.start && input.start !== (old.rework_start?.kind ?? 'fresh'))
              )
                fail('version-conflict', work.revision)
              return { runId: z.string().uuid().parse(old.id) }
            }
            if (!host.rows[0]?.supported) fail('unsupported-capability')
            const { checkout, reworkStart } = await resolveDispatchCheckout(
              client,
              input,
              host.rows[0].rework
            )
            const runId = randomUUID()
            await client.query(
              `INSERT INTO project_assistant.execution_runs(id,project_id,plan_id,attempt,host_id,agent,actor,phase,checkout,rework_start)
            VALUES ($1,$2,$3,$4,$5,$6,$7,'queued',$8,$9)`,
              [
                runId,
                project.id,
                input.planId,
                work.attempt,
                input.hostId,
                input.agent,
                identity.subject,
                checkout,
                reworkStart
              ]
            )
            await recordProjectChange({ client, projectId: project.id, kind: 'plan' })
            return { runId }
          }
        })
      }),
    getPlanExecution: ({ identity, input: raw }: Input<'getPlanExecution'>) =>
      tx(async (client) => {
        const input = ops.getPlanExecution.input.parse(raw)
        const { project } = await executionAccess(client, identity, input.planId, false)
        const result = await client.query(
          `SELECT r.id AS "runId",r.attempt,r.host_id AS "hostId",r.agent,r.phase,r.artifact,r.evidence,
        CASE WHEN r.verdict='live' AND (h.revoked OR h.expires_at<=clock_timestamp() OR r.last_observed<clock_timestamp()-interval '30 seconds')
        THEN 'unverifiable' ELSE r.verdict END AS verdict FROM project_assistant.execution_runs r JOIN project_assistant.execution_hosts h ON h.id=r.host_id
        JOIN project_assistant.plan_work_events e ON e.plan_id=r.plan_id AND e.revision=r.attempt
        JOIN project_assistant.plan_versions v ON v.plan_id=e.plan_id AND v.version=e.version
        ${roomOfPlanVersion}
        JOIN project_assistant.visible_room_members reader ON reader.conversation_id=t.conversation_id AND reader.subject=$2
        WHERE r.plan_id=$1 ORDER BY r.created_at DESC,r.id DESC LIMIT 100`,
          [input.planId, identity.subject]
        )
        if (!input.includeCheckout) return ops.getPlanExecution.output.parse({ runs: result.rows })
        const candidates = await client.query(
          'SELECT repository_url AS "repositoryUrl",branch FROM project_assistant.code_graph_bindings WHERE project_id=$1 AND requested_by=$2 ORDER BY repository_url,branch LIMIT 100',
          [project.id, identity.subject]
        )
        return ops.getPlanExecution.output.parse({
          runs: result.rows,
          configuration: {
            ...(await checkoutDefaults(client, input.planId, 'preview')),
            candidates: candidates.rows,
            previous: await previousCheckout(client, input.planId)
          }
        })
      })
  }
}
