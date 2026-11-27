import {
  ExecutionCheckoutSchema,
  GitDeliverySchema,
  type ExecutionCheckout,
  ProjectExecutionOperations,
  type PlanId
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { isDeepStrictEqual } from 'node:util'
import { fail } from './domain-error.js'

function repositoryIdentity(value: string) {
  const url = new URL(value)
  return `${url.host.toLowerCase()}${url.pathname.replace(/\/$/, '').replace(/\.git$/i, '')}`
}
async function conversationCheckout(client: PoolClient, planId: PlanId, version: number) {
  const { rows } = await client.query<{ checkout: ExecutionCheckout }>(
    `SELECT e.checkout FROM project_assistant.messages m
     JOIN project_assistant.turns t ON t.message_id=m.id
     JOIN project_assistant.generation_effects e ON e.turn_id=t.id
     LEFT JOIN project_assistant.context_proposals p ON p.turn_id=t.id
     JOIN project_assistant.plan_versions v ON v.plan_id=$1 AND v.version=$2
     JOIN project_assistant.generation_attempts a ON a.id=v.attempt_id
     JOIN project_assistant.turns source ON source.id=a.turn_id
     JOIN project_assistant.messages boundary ON boundary.id=source.message_id
     WHERE m.conversation_id=boundary.conversation_id AND m.sequence <= boundary.sequence AND e.checkout IS NOT NULL
     AND (e.kind <> 'proposal' OR p.status = 'accepted')
     AND NOT EXISTS(SELECT 1 FROM project_assistant.withdrawn_messages w WHERE w.message_id=m.id)
     ORDER BY m.sequence`,
    [planId, version]
  )
  let checkout: ExecutionCheckout | undefined
  for (const { checkout: mention } of rows) {
    if (
      mention.repositoryUrl &&
      checkout?.repositoryUrl &&
      repositoryIdentity(checkout.repositoryUrl) !== repositoryIdentity(mention.repositoryUrl)
    )
      checkout = undefined
    checkout = { ...checkout, ...mention }
  }
  return checkout
}

export async function checkoutDefaults(client: PoolClient, planId: PlanId, version?: number) {
  const row = (
    await client.query(
      `SELECT p.checkout AS plan,w.checkout AS workspace, coalesce(work.revision,0) AS revision, coalesce(work.version,p.current_version)::float8 AS version
     FROM project_assistant.plans p JOIN project_assistant.projects w ON w.id=p.project_id
     LEFT JOIN project_assistant.plan_work work ON work.plan_id=p.id WHERE p.id=$1`,
      [planId]
    )
  ).rows[0]
  const plan = ExecutionCheckoutSchema.nullable().parse(row.plan)
  const workspace = ExecutionCheckoutSchema.nullable().parse(row.workspace)
  if (plan) return { plan, effective: plan, source: 'plan' as const, revision: row.revision }
  if (workspace)
    return { plan, effective: workspace, source: 'workspace' as const, revision: row.revision }
  const conversation = await conversationCheckout(client, planId, version ?? row.version)
  return {
    plan,
    effective: conversation ?? {},
    source: conversation ? ('conversation' as const) : ('host' as const),
    revision: row.revision
  }
}

export async function previousCheckout(client: PoolClient, planId: PlanId) {
  const row = (
    await client.query(
      `SELECT r.id,r.host_id,r.checkout,r.git_delivery,w.version::float8 AS version,
      NOT EXISTS (SELECT 1 FROM project_assistant.execution_runs other WHERE other.plan_id=r.plan_id
      AND other.verdict='unverifiable' AND other.phase='failed' AND other.rework_start->>'runId'=r.id::text) AS available
     FROM project_assistant.plan_work w JOIN project_assistant.execution_runs r
       ON r.plan_id=w.plan_id AND r.submission_revision=w.submission
     WHERE w.plan_id=$1 AND w.stage IN ('rework','in-progress') AND r.phase='submitted' AND r.verdict='exited'`,
      [planId]
    )
  ).rows[0]
  if (!row) return null
  const delivery = GitDeliverySchema.nullable().parse(row.git_delivery)
  // Runs predating dispatch snapshots used the plan version's conversation checkout.
  const checkout =
    ExecutionCheckoutSchema.nullable().parse(row.checkout) ??
    (await conversationCheckout(client, planId, row.version)) ??
    {}
  return {
    runId: z.string().uuid().parse(row.id),
    hostId: z.string().uuid().parse(row.host_id),
    branch: delivery?.branch ?? null,
    headSha: delivery?.headSha ?? null,
    checkout,
    canResume: Boolean(row.available && delivery?.branch)
  }
}

export async function resolveDispatchCheckout(
  client: PoolClient,
  input: z.output<typeof ProjectExecutionOperations.dispatchPlanExecution.input>,
  supportsRework: boolean
) {
  const previous = await previousCheckout(client, input.planId)
  if (input.previousRunId && input.previousRunId !== previous?.runId) fail('version-conflict')
  const canResume = Boolean(
    supportsRework && previous?.canResume && previous.hostId === input.hostId && !input.replaceRunId
  )
  const start = input.start ?? (canResume ? 'worktree' : 'fresh')
  if (start === 'fresh')
    return {
      checkout: input.checkout ?? (await checkoutDefaults(client, input.planId)).effective,
      reworkStart: null
    }
  if (!previous || input.replaceRunId || !supportsRework) fail('unsupported-capability')
  if (input.checkout && !isDeepStrictEqual(input.checkout, previous.checkout)) fail('invalid-input')
  if (start === 'worktree') {
    if (!canResume) fail('invalid-input')
    return { checkout: previous.checkout, reworkStart: { kind: start, runId: previous.runId } }
  }
  if (!previous.headSha) fail('invalid-input')
  return { checkout: previous.checkout, reworkStart: { kind: start, sha: previous.headSha } }
}
