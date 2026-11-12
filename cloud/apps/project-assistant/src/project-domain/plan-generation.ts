import { randomUUID } from 'node:crypto'
import {
  PlanIdSchema,
  PlanVersionSchema,
  SnapshotSchema,
  type Identity,
  type ProjectId,
  type TurnMode
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { requireClaim, requireUnexpiredLease } from '../generation/generation-claims.js'
import type { GenerationHooks } from '../generation/generation-hooks.js'
import { fail } from './domain-error.js'
import { readPlanVersion, requirePlan } from './plans.js'

export async function validatePlanMode(input: {
  client: PoolClient
  identity: Identity
  projectId: ProjectId
  mode: TurnMode
}) {
  if (input.mode.kind !== 'revise-plan') return
  const plan = await requirePlan({ ...input, planId: input.mode.planId })
  if (plan.projectId !== input.projectId) fail('not-found')
  if (plan.currentVersion !== input.mode.expectedPlanVersion)
    fail('version-conflict', plan.currentVersion)
}
export function createPlanGenerationHooks(
  options: {
    recordChange?: (input: {
      client: PoolClient
      projectId: ProjectId
      kind: 'plan'
    }) => Promise<void>
  } = {}
): Pick<GenerationHooks, 'validatePlanMode' | 'completePlan'> {
  return {
    validatePlanMode,
    async completePlan({ client, claim, text, usage }) {
      const { record } = await requireClaim(client, claim)
      const mode = record.turn.mode
      if (mode.kind === 'chat') return null
      if (record.turn.attempt.state.kind !== 'streaming' || record.text !== text)
        fail('attempt-conflict')
      const row = (
        await client.query<Record<string, unknown>>(
          'SELECT payload FROM project_assistant.context_snapshots WHERE id=$1 AND attempt_id=$2 AND project_id=$3',
          [record.turn.attempt.state.snapshotId, claim.attemptId, claim.projectId]
        )
      ).rows[0]
      if (!row) fail('not-found')
      const snapshot = SnapshotSchema.parse(row.payload)
      if (
        snapshot.subject !== claim.identity.subject ||
        snapshot.currentMessage.turnId !== claim.turnId
      )
        fail('not-found')
      await validatePlanMode({ client, identity: claim.identity, projectId: claim.projectId, mode })
      if (
        mode.kind === 'revise-plan' &&
        (snapshot.plan?.planId !== mode.planId ||
          snapshot.plan.version !== mode.expectedPlanVersion)
      )
        fail('invalid-input')
      if (mode.kind === 'revise-plan') {
        const original = await readPlanVersion({
          client,
          identity: claim.identity,
          projectId: claim.projectId,
          planId: mode.planId,
          version: mode.expectedPlanVersion
        })
        if (snapshot.plan?.markdown !== original.markdown) fail('invalid-input')
      }
      const planId = mode.kind === 'new-plan' ? PlanIdSchema.parse(randomUUID()) : mode.planId
      const version = mode.kind === 'new-plan' ? 1 : mode.expectedPlanVersion + 1
      const plan = PlanVersionSchema.parse({
        planId,
        version,
        projectId: claim.projectId,
        snapshotId: snapshot.id,
        attemptId: claim.attemptId,
        contextVersion: snapshot.context.version,
        markdown: text,
        usage
      })
      if (mode.kind === 'new-plan')
        await client.query(
          'INSERT INTO project_assistant.plans(id,project_id,title,current_version,context_version) VALUES($1,$2,$3,$4,$5)',
          [planId, claim.projectId, mode.title, version, snapshot.context.version]
        )
      await client.query(
        'INSERT INTO project_assistant.plan_versions(plan_id,project_id,version,snapshot_id,attempt_id,payload) VALUES($1,$2,$3,$4,$5,$6)',
        [planId, claim.projectId, version, snapshot.id, claim.attemptId, JSON.stringify(plan)]
      )
      if (mode.kind === 'revise-plan')
        await client.query(
          'UPDATE project_assistant.plans SET current_version=$2,context_version=$3 WHERE id=$1',
          [planId, version, snapshot.context.version]
        )
      await options.recordChange?.({ client, projectId: claim.projectId, kind: 'plan' })
      await requireUnexpiredLease(client, claim)
      return plan
    }
  }
}
