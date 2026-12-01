import {
  OperationSchemas,
  PlanSchema,
  PlanVersionSchema,
  type Identity,
  type OperationInput,
  type PlanId,
  type ProjectId
} from '@orca-cloud/project-assistant-contract'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { domainResult, fail, parseCommand } from './domain-error.js'
import { requireProject, type ProjectLock } from './project-access.js'
import { requirePlanRoom, roomOfPlanVersion } from './plan-roles.js'
import { nextPageCursor, readPageCursor } from './page-cursor.js'

export async function requirePlan(input: {
  client: PoolClient
  identity: Identity
  planId: PlanId
  projectId?: ProjectId
  lock?: ProjectLock
}) {
  const row = (
    await input.client.query<Record<string, unknown>>(
      'SELECT id, project_id AS "projectId", title, current_version AS "currentVersion", context_version AS "contextVersion" FROM project_assistant.plans WHERE id=$1 AND ($2::uuid IS NULL OR project_id=$2)',
      [input.planId, input.projectId ?? null]
    )
  ).rows[0]
  if (!row) fail('not-found')
  const plan = PlanSchema.parse({
    ...row,
    currentVersion: Number(row.currentVersion),
    contextVersion: Number(row.contextVersion)
  })
  await requireProject({ ...input, projectId: plan.projectId })
  const current = (
    await input.client.query<Record<string, unknown>>(
      'SELECT current_version AS "currentVersion", context_version AS "contextVersion" FROM project_assistant.plans WHERE id=$1',
      [input.planId]
    )
  ).rows[0]
  if (!current) fail('not-found')
  await requirePlanRoom(
    input.client,
    input.planId,
    Number(current.currentVersion),
    input.identity.subject
  )
  return PlanSchema.parse({
    ...plan,
    currentVersion: Number(current.currentVersion),
    contextVersion: Number(current.contextVersion)
  })
}
export async function readPlanVersion(input: {
  client: PoolClient
  identity: Identity
  planId: PlanId
  projectId?: ProjectId
  version: number
  lock?: ProjectLock
}) {
  const current = await requirePlan(input)
  if (input.version !== current.currentVersion)
    await requirePlanRoom(input.client, input.planId, input.version, input.identity.subject)
  const row = (
    await input.client.query<Record<string, unknown>>(
      'SELECT payload FROM project_assistant.plan_versions WHERE plan_id=$1 AND version=$2',
      [input.planId, input.version]
    )
  ).rows[0]
  if (!row) fail('not-found')
  return PlanVersionSchema.parse(row.payload)
}
export function createPlanDomain(options: { pool: Pool }) {
  function execute<T>(run: (client: PoolClient) => Promise<T>) {
    return domainResult(() => domainTransaction(options.pool, run))
  }
  return {
    getPlanVersion: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'getPlanVersion'>
    }) =>
      execute((client) =>
        readPlanVersion({
          client,
          identity,
          lock: 'shared',
          ...parseCommand(OperationSchemas.getPlanVersion.input, input)
        })
      ),
    listPlans: ({
      identity,
      input: raw
    }: {
      identity: Identity
      input: OperationInput<'listPlans'>
    }) =>
      execute(async (client) => {
        const input = parseCommand(OperationSchemas.listPlans.input, raw)
        await requireProject({ client, identity, projectId: input.projectId, lock: 'shared' })
        const scope = {
          kind: 'projects' as const,
          subject: identity.subject,
          scope: `plans:${input.projectId}`
        }
        const cursor = readPageCursor({ ...scope, cursor: input.cursor })
        const upper =
          cursor?.upper ??
          z.coerce
            .number()
            .parse(
              (
                await client.query(
                  'SELECT COALESCE(MAX(position),0) AS upper FROM project_assistant.plans WHERE project_id=$1',
                  [input.projectId]
                )
              ).rows[0].upper
            )
        const rows = (
          await client.query<Record<string, unknown>>(
            `SELECT p.id, p.project_id AS "projectId", p.title, p.current_version AS "currentVersion", p.context_version AS "contextVersion", p.position
            FROM project_assistant.plans p JOIN project_assistant.plan_versions v ON v.plan_id=p.id AND v.version=p.current_version
            ${roomOfPlanVersion}
            JOIN project_assistant.visible_room_members cp ON cp.conversation_id=t.conversation_id AND cp.subject=$5
            WHERE p.project_id=$1 AND p.position>$2 AND p.position<=$3 ORDER BY p.position LIMIT $4`,
            [input.projectId, cursor?.after ?? 0, upper, input.limit + 1, identity.subject]
          )
        ).rows
        const page = rows.slice(0, input.limit)
        const items = page.map((row) =>
          PlanSchema.parse({
            id: row.id,
            projectId: row.projectId,
            title: row.title,
            currentVersion: Number(row.currentVersion),
            contextVersion: Number(row.contextVersion)
          })
        )
        const last = page.at(-1)
        return {
          items,
          nextCursor:
            rows.length > input.limit && last
              ? nextPageCursor({ ...scope, after: Number(last.position), upper })
              : null
        }
      }),
    listPlanVersions: ({
      identity,
      input: raw
    }: {
      identity: Identity
      input: OperationInput<'listPlanVersions'>
    }) =>
      execute(async (client) => {
        const input = parseCommand(OperationSchemas.listPlanVersions.input, raw)
        const plan = await requirePlan({ client, identity, planId: input.planId, lock: 'shared' })
        const scope = {
          kind: 'messages' as const,
          subject: identity.subject,
          scope: `plan-versions:${input.planId}`
        }
        const cursor = readPageCursor({ ...scope, cursor: input.cursor })
        const upper = cursor?.upper ?? plan.currentVersion
        const rows = (
          await client.query<Record<string, unknown>>(
            `SELECT v.payload FROM project_assistant.plan_versions v ${roomOfPlanVersion}
            JOIN project_assistant.visible_room_members cp ON cp.conversation_id=t.conversation_id AND cp.subject=$5
            WHERE v.plan_id=$1 AND v.version>$2 AND v.version<=$3 ORDER BY v.version LIMIT $4`,
            [input.planId, cursor?.after ?? 0, upper, input.limit + 1, identity.subject]
          )
        ).rows
        const items = rows.slice(0, input.limit).map((row) => PlanVersionSchema.parse(row.payload))
        const last = items.at(-1)
        return {
          items,
          nextCursor:
            rows.length > input.limit && last
              ? nextPageCursor({ ...scope, after: last.version, upper })
              : null
        }
      })
  }
}
export type PlanDomain = ReturnType<typeof createPlanDomain>
