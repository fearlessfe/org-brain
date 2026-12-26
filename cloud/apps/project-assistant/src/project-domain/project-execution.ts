import { isDeepStrictEqual } from 'node:util'
import { checkoutDefaults, previousCheckout, resolveDispatchCheckout } from './dispatch-checkout.js'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  API_PREFIX,
  ParallelJobSchema,
  type ParallelJob,
  ProjectExecutionOperations as ops,
  type Identity
} from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'
import type { Pool, PoolClient } from 'pg'
import { isMultiMemberExecutionEnabled } from '../backend-runtime-configuration.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { recordProjectChange } from '../project-notifications/project-changes.js'
import { domainResult, fail } from './domain-error.js'
import { requireProject } from './project-access.js'
import { readPlanWorkState } from './plan-work.js'
import { activeAttempt, executionAccess, hostDigest } from './execution-access.js'
import { withOperationReceipt } from './operation-receipts.js'
import { createExecutionHostProtocol } from './execution-host-protocol.js'
import { convergeTimedOutRevokedRuns, mapRevocationReason } from './execution-revocation.js'
import { roomOfPlanVersion } from './plan-roles.js'

type Input<K extends keyof typeof ops> = {
  identity: Identity
  input: z.input<(typeof ops)[K]['input']>
}
export function createProjectExecution(options: {
  pool: Pool
  issuer: string
  multiMemberExecutionEnabled?: boolean
}) {
  const tx = <T>(run: (client: PoolClient) => Promise<T>) =>
    domainResult(() => domainTransaction(options.pool, run))
  const multiMemberEnabled = () =>
    options.multiMemberExecutionEnabled ?? isMultiMemberExecutionEnabled()
  return {
    host: createExecutionHostProtocol(options),
    pairExecutionHost: ({ identity, input: raw }: Input<'pairExecutionHost'>) =>
      tx(async (client) => {
        const input = ops.pairExecutionHost.input.parse(raw)
        const project = await requireProject({
          client,
          identity,
          projectId: input.projectId,
          write: true
        })
        if (!multiMemberEnabled() && project.owner !== identity.subject) fail('forbidden')
        const hostId = randomUUID(),
          token = randomBytes(32).toString('hex')
        await client.query(
          `INSERT INTO project_assistant.execution_hosts(id,project_id,subject,label,digest,expires_at)
        VALUES($1,$2,$3,$4,$5,clock_timestamp()+interval '30 days')`,
          [hostId, input.projectId, identity.subject, input.label, hostDigest(token)]
        )
        await recordProjectChange({ client, projectId: input.projectId, kind: 'plan' })
        return {
          hostId,
          projectId: input.projectId,
          token,
          endpoint: API_PREFIX + '/execution-host'
        }
      }),
    revokeExecutionHost: ({ identity, input: raw }: Input<'revokeExecutionHost'>) =>
      tx(async (client) => {
        const input = ops.revokeExecutionHost.input.parse(raw)
        await requireProject({ client, identity, projectId: input.projectId, write: true })
        const existing = (
          await client.query<{ subject: string }>(
            'SELECT subject FROM project_assistant.execution_hosts WHERE id=$1 AND project_id=$2 FOR UPDATE',
            [input.hostId, input.projectId]
          )
        ).rows[0]
        if (!existing) fail('not-found')
        if (existing.subject !== identity.subject) fail('forbidden')
        await client.query(
          'UPDATE project_assistant.execution_hosts SET revoked=true WHERE id=$1 AND project_id=$2 AND subject=$3',
          [input.hostId, input.projectId, identity.subject]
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
        const stripCapabilityKeys: string[] = []
        if (!input.includeRework) stripCapabilityKeys.push('rework')
        if (!input.includeProjectWorkspace) stripCapabilityKeys.push('projectWorkspace')
        if (!input.includeTemporaryWorkspaceAgents)
          stripCapabilityKeys.push('temporaryWorkspaceAgents')
        if (!input.includeProtocolCapabilities)
          stripCapabilityKeys.push('hostKind', 'dispatchProtocolV2', 'readyRepositoryIds')
        const capabilitiesSelect = input.includeCapabilities
          ? stripCapabilityKeys.length > 0
            ? `, capabilities - ARRAY[${stripCapabilityKeys.map((key) => `'${key}'`).join(',')}]::text[] AS capabilities`
            : ', capabilities'
          : ''
        const result = await client.query(
          `SELECT id,label,to_char(last_seen AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "lastSeen"${input.includeVerification ? ',supports_verification AS "supportsVerification"' : ''}${input.includeParallel ? ',supports_parallel AS "supportsParallel"' : ''}${capabilitiesSelect}${stageSelect}
        FROM project_assistant.execution_hosts WHERE project_id=$1 AND subject=$2 AND NOT revoked AND expires_at>clock_timestamp() AND ($3::uuid[] IS NULL OR (worker_id=ANY($3) AND last_seen>clock_timestamp()-interval '30 seconds')) ORDER BY label,id`,
          [input.projectId, identity.subject, input.workerIds ?? null]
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
        if (!multiMemberEnabled() && project.owner !== identity.subject) fail('forbidden')
        return withOperationReceipt({
          client,
          subject: identity.subject,
          requestId: input.requestId,
          operation: 'dispatchPlanExecution',
          payload: input,
          response: ops.dispatchPlanExecution.output,
          authorizeReplay: async () => {},
          execute: async () => {
            await convergeTimedOutRevokedRuns(client, { planId: input.planId })
            const work = await activeAttempt(client, input.planId)
            if (!work || work.revision !== input.expectedRevision)
              fail('version-conflict', work?.revision)
            if (input.verifier && (input.verifier === input.agent || input.agent === 'pi'))
              fail('invalid-input')
            const host = await client.query<{
              subject: string
              revoked: boolean
              live: boolean
              supports_parallel: boolean
              supported: boolean
              rework: boolean
            }>(
              `SELECT subject, revoked, supports_parallel, (expires_at > clock_timestamp()) AS live,
                 ((capabilities IS NULL AND $3 <> 'pi') OR (capabilities->'agents') ? $3)
                 AND ($4::text IS NULL OR (supports_verification AND (capabilities->'agents') ? $4)) AS supported,
                 COALESCE(capabilities->>'rework' = 'true', false) AS rework
               FROM project_assistant.execution_hosts
               WHERE id = $1 AND project_id = $2`,
              [input.hostId, project.id, input.agent, input.verifier ?? null]
            )
            const hostRow = host.rows[0]
            if (!hostRow) fail('not-found')
            if (hostRow.subject !== identity.subject) fail('forbidden')
            if (hostRow.revoked) fail('host-revoked')
            if (!hostRow.live) fail('not-found')
            const old = (
              await client.query(
                `SELECT id,host_id,agent,verifier,parallel_job,checkout,rework_start FROM project_assistant.execution_runs WHERE plan_id=$1 AND attempt=$2 AND phase<>'failed'`,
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
                !isDeepStrictEqual(old.parallel_job?.plan, input.parallel) ||
                old.verifier !== (input.verifier ?? null) ||
                (input.checkout && !isDeepStrictEqual(old.checkout, input.checkout)) ||
                (input.start && input.start !== (old.rework_start?.kind ?? 'fresh'))
              )
                fail('version-conflict', work.revision)
              return { runId: z.string().uuid().parse(old.id) }
            }
            if (!hostRow.supported) fail('unsupported-capability')
            const { checkout, reworkStart } = await resolveDispatchCheckout(
              client,
              input,
              hostRow.rework
            )
            let parallel: ParallelJob | null = null
            if (input.parallel) {
              if (!hostRow.supports_parallel) fail('unsupported-capability')
              const { sections, retryOf } = input.parallel
              const state = await readPlanWorkState(client, input.planId)
              if (
                !input.verifier ||
                sections[0]?.agent !== input.agent ||
                sections.length !== state.criteria.length ||
                reworkStart ||
                Object.keys(checkout).length
              )
                fail('invalid-input')
              parallel = {
                plan: input.parallel,
                progress: sections.map(() => ({ state: 'waiting' }))
              }
              if (retryOf) {
                const previous = await client.query(
                  `SELECT parallel_job FROM project_assistant.execution_runs
                   WHERE id=$1 AND plan_id=$2 AND attempt=$3 AND host_id=$4 AND actor=$5 AND phase='failed'
                   AND revoked_at IS NULL AND verdict='exited'`,
                  [retryOf, input.planId, work.attempt, input.hostId, identity.subject]
                )
                const source = ParallelJobSchema.safeParse(previous.rows[0]?.parallel_job)
                if (!source.success || !isDeepStrictEqual(source.data.plan.sections, sections))
                  fail('version-conflict')
                parallel.progress = source.data.progress.map((item) =>
                  item.state === 'done' ? item : { state: 'waiting' }
                )
              }
            }
            const runId = randomUUID()
            await client.query(
              `INSERT INTO project_assistant.execution_runs(id,project_id,plan_id,attempt,host_id,agent,actor,phase,checkout,rework_start,verifier,parallel_job)
            VALUES ($1,$2,$3,$4,$5,$6,$7,'queued',$8,$9,$10,$11)`,
              [
                runId,
                project.id,
                input.planId,
                work.attempt,
                input.hostId,
                input.agent,
                identity.subject,
                checkout,
                reworkStart,
                input.verifier ?? null,
                parallel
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
        await convergeTimedOutRevokedRuns(client, { planId: input.planId })
        const result = await client.query(
          `SELECT r.id AS "runId",r.attempt,r.host_id AS "hostId",r.agent,r.verifier,r.parallel_job,r.phase,r.artifact,r.evidence,
        CASE WHEN r.verdict='live' AND (h.revoked OR h.expires_at<=clock_timestamp() OR r.last_observed<clock_timestamp()-interval '30 seconds')
        THEN 'unverifiable' ELSE r.verdict END AS verdict,r.revocation_reason,r.revoked_at IS NOT NULL AS revoked,
        r.revocation_stopped_at IS NOT NULL AS revocation_stopped
        FROM project_assistant.execution_runs r JOIN project_assistant.execution_hosts h ON h.id=r.host_id
        JOIN project_assistant.plan_work_events e ON e.plan_id=r.plan_id AND e.revision=r.attempt
        JOIN project_assistant.plan_versions v ON v.plan_id=e.plan_id AND v.version=e.version
        ${roomOfPlanVersion}
        JOIN project_assistant.visible_room_members reader ON reader.conversation_id=t.conversation_id AND reader.subject=$2
        WHERE r.plan_id=$1 ORDER BY r.created_at DESC,r.id DESC LIMIT 100`,
          [input.planId, identity.subject]
        )
        // Revocation is opt-in so strict clients that predate it keep parsing runs.
        const runs = result.rows.map(
          ({ revocation_reason, revoked, revocation_stopped, verifier, parallel_job, ...run }) => ({
            ...run,
            ...(input.includeParallel && parallel_job && { parallel: parallel_job }),
            ...(input.includeVerification && verifier && { verifier }),
            ...(input.includeRevocation &&
              revoked && {
                revocation: {
                  code: mapRevocationReason(revocation_reason),
                  stopConfirmed: revocation_stopped
                }
              })
          })
        )
        if (!input.includeCheckout) return ops.getPlanExecution.output.parse({ runs })
        const candidates = await client.query(
          'SELECT repository_url AS "repositoryUrl",branch FROM project_assistant.code_graph_bindings WHERE project_id=$1 AND requested_by=$2 ORDER BY repository_url,branch LIMIT 100',
          [project.id, identity.subject]
        )
        return ops.getPlanExecution.output.parse({
          runs,
          configuration: {
            ...(await checkoutDefaults(client, input.planId, 'preview')),
            candidates: candidates.rows,
            previous: await previousCheckout(client, input.planId)
          }
        })
      })
  }
}
