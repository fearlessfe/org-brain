import { randomUUID } from 'node:crypto'
import {
  PersonalWorkOperations,
  type Identity,
  type OperationInput
} from '@orca-cloud/project-assistant-contract'
import type { Pool } from 'pg'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { domainResult, fail, parseCommand } from '../project-domain/domain-error.js'
import { withOperationReceipt } from '../project-domain/operation-receipts.js'
import { readPlanRoles, requirePlanRoom } from '../project-domain/plan-roles.js'
import { requirePlan } from '../project-domain/plans.js'
import { readPlanWorkState } from '../project-domain/plan-work.js'
import { requireProject } from '../project-domain/project-access.js'
import { recordProjectChange } from '../project-notifications/project-changes.js'

export function reviewRequests(pool: Pool, supportsActivity: (subject: string) => boolean) {
  return ({
    identity,
    input: raw
  }: {
    identity: Identity
    input: OperationInput<'planReviewRequest'>
  }) =>
    domainResult(() =>
      domainTransaction(pool, async (client) => {
        if (!supportsActivity(identity.subject)) fail('unsupported-capability')
        const schema = PersonalWorkOperations.planReviewRequest
        const input = parseCommand(schema.input, raw)
        const { planId, version, action } = input
        const write = action.kind !== 'status'
        const plan = await requirePlan({
          client,
          identity,
          planId,
          lock: write ? 'exclusive' : 'shared'
        })
        const project = await requireProject({
          client,
          identity,
          projectId: plan.projectId,
          write,
          lock: write ? 'exclusive' : 'shared'
        })
        const roles = await readPlanRoles(client, planId, project.owner)
        if (identity.subject !== roles.executor && identity.subject !== project.owner)
          fail('not-found')
        if (version !== plan.currentVersion) fail('version-conflict')
        const state = await readPlanWorkState(client, planId)
        if (state.version && state.version !== version)
          await requirePlanRoom(client, planId, state.version, identity.subject)
        const pending = async () => {
          const { rows } = await client.query<{ id: string }>(
            "SELECT id FROM project_assistant.plan_review_requests WHERE plan_id=$1 AND version=$2 AND state='pending'",
            [planId, version]
          )
          return { invitationId: rows[0]?.id ?? null }
        }
        if (action.kind === 'status') return pending()
        await withOperationReceipt({
          client,
          subject: identity.subject,
          requestId: action.requestId,
          operation: 'planReviewRequest',
          payload: input,
          response: schema.output,
          authorizeReplay: async () => {},
          execute: async () => {
            if (action.kind === 'request') {
              if (
                roles.reviewer !== action.reviewer ||
                state.revision !== action.expectedRevision ||
                state.stage === 'accepted' ||
                (state.version === version &&
                  !['discussion', 'deferred', 'changes-requested'].includes(state.stage))
              )
                fail('version-conflict')
              if (!supportsActivity(roles.reviewer)) fail('unsupported-capability')
              await requirePlanRoom(client, planId, version, roles.reviewer)
              if (state.version && state.version !== version)
                await requirePlanRoom(client, planId, state.version, roles.reviewer)
              if ((await pending()).invitationId) fail('version-conflict')
              await client.query(
                `INSERT INTO project_assistant.plan_review_requests(id,plan_id,version,requested_by)
              VALUES($1,$2,$3,$4)`,
                [randomUUID(), planId, version, identity.subject]
              )
            } else {
              const result = await client.query(
                `UPDATE project_assistant.plan_review_requests
              SET state='withdrawn',closed_at=clock_timestamp()
              WHERE plan_id=$1 AND version=$2 AND id=$3 AND state='pending'`,
                [planId, version, action.invitationId]
              )
              if (!result.rowCount) fail('version-conflict')
            }
            await recordProjectChange({ client, projectId: project.id, kind: 'plan' })
            return pending()
          }
        })
        return pending()
      })
    )
}
