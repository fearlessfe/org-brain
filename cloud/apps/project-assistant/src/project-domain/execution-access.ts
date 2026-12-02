import { createHash } from 'node:crypto'
import type { Identity, PlanId } from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { fail } from './domain-error.js'
import { requirePlan } from './plans.js'
import { requireProject } from './project-access.js'
import { readPlanRoles, requirePlanRoom } from './plan-roles.js'
export const hostDigest = (secret: string) => createHash('sha256').update(secret).digest('hex')
export async function executionAccess(
  client: PoolClient,
  identity: Identity,
  planId: PlanId,
  write: boolean
) {
  const lock = write ? 'exclusive' : 'shared'
  const plan = await requirePlan({ client, identity, planId, lock })
  const project = await requireProject({ client, identity, projectId: plan.projectId, write, lock })
  const state = await client.query(
    'SELECT version::float8 AS version FROM project_assistant.plan_work WHERE plan_id=$1',
    [planId]
  )
  await requirePlanRoom(
    client,
    planId,
    z.number().parse(state.rows[0]?.version ?? plan.currentVersion),
    identity.subject
  )
  const roles = await readPlanRoles(client, plan.id, project.owner)
  if (
    project.owner !== identity.subject &&
    roles.executor !== identity.subject &&
    (write || roles.reviewer !== identity.subject)
  )
    fail('not-found')
  return { plan, project }
}
export async function activeAttempt(client: PoolClient, planId: PlanId) {
  const { rows } = await client.query(
    `SELECT w.revision, e.revision AS attempt FROM project_assistant.plan_work w
    JOIN LATERAL (SELECT revision FROM project_assistant.plan_work_events WHERE plan_id=w.plan_id AND action->>'kind'='start'
    ORDER BY revision DESC LIMIT 1) e ON true WHERE w.plan_id=$1 AND w.stage='in-progress'`,
    [planId]
  )
  return z
    .object({ revision: z.number(), attempt: z.number() })
    .nullable()
    .parse(rows[0] ?? null)
}
