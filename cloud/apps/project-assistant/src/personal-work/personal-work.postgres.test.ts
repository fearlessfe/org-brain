import { randomUUID } from 'node:crypto'
import {
  PlanIdSchema,
  PlanVersionSchema,
  type WorkAction
} from '@orca-cloud/project-assistant-contract'
import { expect, it } from 'vitest'
import {
  contextIdentity as owner,
  contextOk as ok,
  createContextDatabase,
  otherContextIdentity as reviewer
} from '../../test-support/project-context-database.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { persistContextSnapshot } from '../project-context/context-snapshot-store.js'
import { grantRoomMember } from '../project-domain/plan-roles.js'
import { createPlanWorkDomain } from '../project-domain/plan-work.js'
import { createPersonalWork } from './index.js'

type Database = Awaited<ReturnType<typeof createContextDatabase>>

async function prepare(db: Database) {
  const turn = await db.turn()
  const { project, conversation, attemptId } = turn
  const planId = PlanIdSchema.parse(randomUUID())
  const snapshot = await db.snapshot(turn)
  const plan = PlanVersionSchema.parse({
    planId,
    projectId: project.id,
    version: 1,
    snapshotId: snapshot.id,
    attemptId,
    contextVersion: snapshot.context.version,
    markdown: 'Delivery',
    usage: { inputTokens: 20, outputTokens: 30 }
  })
  await domainTransaction(db.applicationPool, async (client) => {
    await persistContextSnapshot({ client, identity: owner, snapshot })
    await grantRoomMember(client, project.id, conversation.id, reviewer.subject)
    await client.query(
      `INSERT INTO project_assistant.plans(id,project_id,title,current_version,context_version)
       VALUES($1,$2,'Delivery',1,0)`,
      [planId, project.id]
    )
    await client.query(
      `INSERT INTO project_assistant.plan_versions(plan_id,project_id,version,snapshot_id,attempt_id,payload)
       VALUES($1,$2,1,$3,$4,$5)`,
      [planId, project.id, snapshot.id, attemptId, plan]
    )
    await client.query(
      `INSERT INTO project_assistant.plan_roles(plan_id,project_id,executor,reviewer)
       VALUES($1,$2,$3,$4)`,
      [planId, project.id, owner.subject, reviewer.subject]
    )
  })
  const work = createPlanWorkDomain(db.applicationPool)
  let expectedRevision = 0
  async function write(action: WorkAction) {
    const result = ok(
      await work.updatePlanWork({
        identity: owner,
        input: { planId, version: 1, expectedRevision, requestId: randomUUID(), action }
      })
    )
    expectedRevision = result.revision
  }
  await write({ kind: 'approve', reason: 'Approved', criteria: ['Valid'] })
  await write({ kind: 'create-task' })
  await write({ kind: 'start' })
  await write({ kind: 'submit', artifact: 'Build', evidence: 'Log' })
  return { project, planId, write, messageId: turn.message.id }
}

it.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'rechecks the assigned reviewer and invalidates the old target even when reassigned back',
  async () => {
    const db = await createContextDatabase()
    try {
      const service = createPersonalWork(db.applicationPool)
      const { planId, project } = await prepare(db)
      const mine = () => service.listMyWork({ identity: reviewer, input: {} }).then(ok)
      const page = await mine()
      expect(page.total).toBe(1)
      const first = page.items[0]
      if (!first) throw new Error('Missing submission')
      const { itemKey } = first
      const resolve = () => service.resolveWorkTarget({ identity: reviewer, input: { itemKey } })
      expect(ok(await resolve()).item.target.submission).toBe(4)
      for (const identity of [owner, reviewer]) {
        await db.applicationPool.query(
          'UPDATE project_assistant.plan_roles SET reviewer=$1 WHERE plan_id=$2',
          [identity.subject, planId]
        )
        expect(await resolve()).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      }
      const current = (await mine()).items[0]
      if (!current) throw new Error('Missing reassigned submission')
      expect(current.itemKey).not.toBe(itemKey)
      await db.applicationPool.query('SELECT project_assistant.revoke_private_rooms($1,$2)', [
        project.id,
        reviewer.subject
      ])
      expect(await mine()).toMatchObject({ items: [], badgeCount: 0, total: 0 })
      expect(
        await service.resolveWorkTarget({ identity: reviewer, input: { itemKey: current.itemKey } })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    } finally {
      await db.close()
    }
  }
)

it.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'expires a page after reassignment back to its reviewer while preserving it across self-review',
  async () => {
    const db = await createContextDatabase()
    try {
      const service = createPersonalWork(db.applicationPool)
      const first = await prepare(db)
      const second = await prepare(db)
      const page = ok(await service.listMyWork({ identity: reviewer, input: { limit: 1 } }))
      expect(page.items[0]?.target.planId).toBe(first.planId)
      const cursor = page.nextCursor
      if (!cursor) throw new Error('Missing next page')
      const next = () => service.listMyWork({ identity: reviewer, input: { cursor, limit: 1 } })
      await first.write({
        kind: 'self-review',
        messageId: first.messageId,
        dimension: 'risk',
        grade: 'meets',
        reason: 'Reviewed'
      })
      expect(ok(await next()).items[0]?.target.planId).toBe(second.planId)
      for (const identity of [owner, reviewer]) {
        await db.applicationPool.query(
          'UPDATE project_assistant.plan_roles SET reviewer=$1 WHERE plan_id=$2',
          [identity.subject, first.planId]
        )
      }
      expect(await next()).toMatchObject({ kind: 'error', error: { code: 'cursor-expired' } })
    } finally {
      await db.close()
    }
  }
)
