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
import {
  expireStaleDispatchLeasesToRecoveryPending,
  readLocalDispatchRecord
} from '../project-domain/local-dispatches.js'
import { createPlanWorkDomain } from '../project-domain/plan-work.js'
import { createPersonalWork } from './index.js'

type Database = Awaited<ReturnType<typeof createContextDatabase>>

async function addHost(db: Database, projectId: string) {
  const host = randomUUID()
  await db.applicationPool.query(
    `INSERT INTO project_assistant.execution_hosts(id,project_id,subject,label,digest,expires_at)
     VALUES($1,$2,$3,'PC','host',clock_timestamp()+interval '1 hour')`,
    [host, projectId, owner.subject]
  )
  return host
}

async function prepare(db: Database, submit = true) {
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
  if (submit) {
    await write({ kind: 'approve', reason: 'Approved', criteria: ['Valid'] })
    await write({ kind: 'create-task' })
    await write({ kind: 'start' })
    await write({ kind: 'submit', artifact: 'Build', evidence: 'Log' })
  }
  return { project, planId, write, messageId: turn.message.id, turn }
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
      expect(ok(await resolve()).item.target).toMatchObject({ submission: 4 })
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
      expect(page.items[0]?.target).toMatchObject({ planId: first.planId })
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
      expect(ok(await next()).items[0]?.target).toMatchObject({ planId: second.planId })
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

const postgres = it.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)

postgres(
  'removing a pilot account restores A1 visibility and prevents a stale client writing personal state',
  async () => {
    const db = await createContextDatabase()
    try {
      await prepare(db)
      const active = createPersonalWork(db.applicationPool, new Set([reviewer.subject]))
      const restricted = createPersonalWork(db.applicationPool, new Set([owner.subject]))
      const args = { identity: reviewer, input: {}, activity: true }
      const [item] = ok(await active.listMyWork(args)).items
      if (!item) throw new Error('Missing submission')
      const { itemKey } = item
      ok(
        await active.updateMyWork({
          identity: reviewer,
          input: {
            itemKey,
            expectedRevision: 0,
            action: { kind: 'snooze', until: '2099-01-01T00:00:00Z' }
          }
        })
      )
      const fallback = ok(await restricted.listMyWork(args))
      expect(fallback.badgeCount).toBe(1)
      expect(fallback.items[0]).not.toHaveProperty('stateRevision')
      expect(
        await restricted.updateMyWork({
          identity: reviewer,
          input: { itemKey, expectedRevision: 1, action: { kind: 'restore' } }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'unsupported-capability' } })
      expect(ok(await active.listMyWork(args)).items).toMatchObject([
        { group: 'later', stateRevision: 1 }
      ])
    } finally {
      await db.close()
    }
  }
)

postgres(
  'a stale device cannot snooze a restored submission or a subsequent delivery',
  async () => {
    const db = await createContextDatabase()
    try {
      const service = createPersonalWork(db.applicationPool)
      const { write } = await prepare(db)
      const mine = () => service.listMyWork({ identity: reviewer, input: {} }).then(ok)
      const first = (await mine()).items[0]
      if (!first) throw new Error('Missing submission')
      const snooze = {
        itemKey: first.itemKey,
        expectedRevision: 0,
        action: { kind: 'snooze' as const, until: '2099-01-01T00:00:00Z' }
      }
      const save = () => service.updateMyWork({ identity: reviewer, input: snooze })
      expect(await service.updateMyWork({ identity: owner, input: snooze })).toMatchObject({
        kind: 'error',
        error: { code: 'not-found' }
      })
      expect(ok(await save())).toEqual({ revision: 1 })
      expect(await mine()).toMatchObject({ badgeCount: 0, counts: { action: 0, later: 1 } })
      ok(
        await service.updateMyWork({
          identity: reviewer,
          input: { itemKey: first.itemKey, expectedRevision: 1, action: { kind: 'restore' } }
        })
      )
      expect(await save()).toMatchObject({ kind: 'error', error: { code: 'version-conflict' } })
      expect(await mine()).toMatchObject({ badgeCount: 1, counts: { action: 1, later: 0 } })
      await write({
        kind: 'inspect',
        submission: 4,
        checks: [{ criterion: 'Valid', passed: false, note: 'Fix' }]
      })
      await write({ kind: 'start' })
      await write({ kind: 'submit', artifact: 'New build', evidence: 'Log' })
      expect(await save()).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      expect((await mine()).items[0]).toMatchObject({ stateRevision: 0, target: { submission: 7 } })
      await write({
        kind: 'inspect',
        submission: 7,
        checks: [{ criterion: 'Valid', passed: false, note: 'Fix' }]
      })
      expect(ok(await service.listMyWork({ identity: owner, input: {} })).items).toMatchObject([
        { kind: 'rework', risk: 'returned-twice', repeatedChecks: [1] }
      ])
    } finally {
      await db.close()
    }
  }
)

postgres(
  'only a live explicit invitation reaches the reviewer and replay cannot reopen it',
  async () => {
    const db = await createContextDatabase()
    try {
      const service = createPersonalWork(db.applicationPool)
      const { planId, write } = await prepare(db, false)
      const mine = () => service.listMyWork({ identity: reviewer, input: {} }).then(ok)
      const input = {
        planId,
        version: 1,
        action: {
          kind: 'request' as const,
          expectedRevision: 0,
          reviewer: reviewer.subject,
          requestId: randomUUID()
        }
      }
      const request = () => service.planReviewRequest({ identity: owner, input })
      expect((await mine()).items).toEqual([])
      expect(await service.planReviewRequest({ identity: reviewer, input })).toMatchObject({
        kind: 'error',
        error: { code: 'not-found' }
      })
      const { invitationId } = ok(await request())
      if (!invitationId) throw new Error('Missing invitation')
      expect((await mine()).items).toMatchObject([{ kind: 'review-plan' }])
      ok(
        await service.planReviewRequest({
          identity: owner,
          input: {
            planId,
            version: 1,
            action: { kind: 'withdraw', invitationId, requestId: randomUUID() }
          }
        })
      )
      expect(ok(await request()).invitationId).toBeNull()
      expect((await mine()).items).toEqual([])
      input.action.requestId = randomUUID()
      ok(await request())
      await write({ kind: 'approve', reason: 'OK', criteria: ['Valid'] })
      expect((await mine()).items).toEqual([])
      expect(ok(await service.listMyWork({ identity: owner, input: {} })).items).toMatchObject([
        { kind: 'create-task' }
      ])
      expect(
        ok(await service.listMyWork({ identity: owner, input: {}, activity: false })).items
      ).toEqual([])
    } finally {
      await db.close()
    }
  }
)

postgres(
  'a pending secret is generic, unsnoozable and bound to the current worker lease',
  async () => {
    const db = await createContextDatabase()
    try {
      const { turn } = await prepare(db, false)
      const service = createPersonalWork(db.applicationPool)
      await db.applicationPool.query(
        `UPDATE project_assistant.generation_attempts
   SET state='{"kind":"streaming"}',worker_id='worker',generation=1,lease_expires_at=clock_timestamp()+interval '1 minute'
   WHERE id=$1`,
        [turn.attemptId]
      )
      await db.applicationPool.query(
        `INSERT INTO project_assistant.user_requests
   (id,issuer,subject,turn_id,attempt_id,generation,worker_id,request,state,expires_at)
   VALUES($1,$2,$3,$4,$5,1,'worker','{"kind":"use","credentialName":"sensitive-name"}','pending',clock_timestamp()+interval '5 minutes')`,
        [randomUUID(), owner.issuer, owner.subject, turn.turnId, turn.attemptId]
      )
      const mine = () => service.listMyWork({ identity: owner, input: {} }).then(ok)
      const first = (await mine()).items[0]
      if (!first) throw new Error('Missing credential request')
      expect(first.kind).toBe('credential')
      expect(JSON.stringify(first)).not.toContain('sensitive-name')
      expect(ok(await service.listMyWork({ identity: reviewer, input: {} })).total).toBe(0)
      expect(
        await service.updateMyWork({
          identity: owner,
          input: {
            itemKey: first.itemKey,
            expectedRevision: 0,
            action: { kind: 'snooze', until: '2099-01-01T00:00:00Z' }
          }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'invalid-input' } })
      await db.applicationPool.query(
        "UPDATE project_assistant.user_requests SET expires_at=clock_timestamp()-interval '1 second' WHERE attempt_id=$1",
        [turn.attemptId]
      )
      expect((await mine()).total).toBe(0)
      expect(
        await service.resolveWorkTarget({ identity: owner, input: { itemKey: first.itemKey } })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      await db.applicationPool.query(
        "UPDATE project_assistant.user_requests SET expires_at=clock_timestamp()+interval '5 minutes' WHERE attempt_id=$1",
        [turn.attemptId]
      )
      await db.applicationPool.query(
        'UPDATE project_assistant.generation_attempts SET generation=2 WHERE id=$1',
        [turn.attemptId]
      )
      expect((await mine()).badgeCount).toBe(0)
      expect(
        await service.resolveWorkTarget({ identity: owner, input: { itemKey: first.itemKey } })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    } finally {
      await db.close()
    }
  }
)

postgres(
  'a stale report is not a failure, and a retry replaces only the current execution risk',
  async () => {
    const db = await createContextDatabase()
    try {
      const { planId, project, write } = await prepare(db, false)
      const service = createPersonalWork(db.applicationPool)
      const mine = () => service.listMyWork({ identity: owner, input: {} }).then(ok)
      await write({ kind: 'approve', reason: 'OK', criteria: ['Valid'] })
      await write({ kind: 'create-task' })
      expect((await mine()).items).toMatchObject([{ kind: 'start' }])
      await write({ kind: 'start' })
      const host = await addHost(db, project.id)
      const run = () =>
        db.applicationPool.query(
          `INSERT INTO project_assistant.execution_runs(id,project_id,plan_id,attempt,host_id,agent,actor,phase)
  VALUES($1,$2,$3,3,$4,'codex',$5,'queued')`,
          [randomUUID(), project.id, planId, host, owner.subject]
        )
      await run()
      const observe = (phase: string, verdict: string, minutes: number) =>
        db.applicationPool.query(
          "UPDATE project_assistant.execution_runs SET phase=$1,verdict=$2,last_observed=statement_timestamp()-$3*interval '1 minute' WHERE plan_id=$4",
          [phase, verdict, minutes, planId]
        )
      await observe('running', 'live', 3)
      expect(await mine()).toMatchObject({ badgeCount: 0, counts: { following: 1, attention: 0 } })
      await observe('running', 'live', 6)
      const attention = ok(
        await service.listMyWork({ identity: owner, input: { group: 'attention' } })
      )
      expect(attention).toMatchObject({ badgeCount: 0, hasRisk: true, total: 1 })
      const warning = attention.items[0]
      expect(warning).toMatchObject({ group: 'attention', risk: 'unverified' })
      await observe('running', 'live', 0)
      expect((await mine()).items).toMatchObject([{ group: 'following' }])
      await observe('failed', 'exited', 0)
      const failure = (await mine()).items[0]
      expect(failure).toMatchObject({ group: 'attention', risk: 'execution-failed' })
      expect(failure?.itemKey).not.toBe(warning?.itemKey)
      await run()
      expect(await mine()).toMatchObject({
        items: [{ group: 'following' }],
        badgeCount: 0,
        hasRisk: false,
        counts: { attention: 0 }
      })
    } finally {
      await db.close()
    }
  }
)

postgres(
  'a temporary dispatch follows its requester and only a new wait resets personal state',
  async () => {
    const db = await createContextDatabase()
    try {
      const { turn, project } = await prepare(db, false)
      const service = createPersonalWork(db.applicationPool)
      const mine = () => service.listMyWork({ identity: owner, input: {} }).then(ok)
      const host = await addHost(db, project.id)
      const id = randomUUID()
      const attempt = randomUUID()
      await db.applicationPool.query(
        `INSERT INTO project_assistant.local_agent_dispatches
    (id,project_id,conversation_id,requested_by,host_id,action,execution_policy,preferred_agent,repository_ids,
    repository_keys,task_title,task_prompt,git_delivery,proposal_hash,status)
    VALUES($1,$2,$3,$4,$5,'modify','workspace-write','codex','{}','[]','Temporary','private-prompt','temporary-directory',
    repeat('a',64),'awaiting-confirmation')`,
        [id, project.id, turn.conversation.id, owner.subject, host]
      )
      expect((await mine()).items).toMatchObject([
        { kind: 'awaiting-confirmation', target: { dispatchId: id } }
      ])
      expect(ok(await service.listMyWork({ identity: reviewer, input: {} })).total).toBe(0)
      await db.applicationPool.query(
        `INSERT INTO project_assistant.local_dispatch_attempts
    (id,dispatch_id,attempt_number,host_id,status,lease_expires_at)
    VALUES($1,$2,1,$3,'awaiting-input',clock_timestamp()+interval '1 hour')`,
        [attempt, id, host]
      )
      await db.applicationPool.query(
        `UPDATE project_assistant.local_agent_dispatches SET
    active_attempt_id=$2,active_attempt_number=1,status='awaiting-input' WHERE id=$1`,
        [id, attempt]
      )
      const first = (await mine()).items[0]
      if (!first) throw new Error('Missing wait')
      ok(
        await service.updateMyWork({
          identity: owner,
          input: { itemKey: first.itemKey, expectedRevision: 0, action: { kind: 'seen' } }
        })
      )
      const transition = (status: string) =>
        db.applicationPool.query(
          'UPDATE project_assistant.local_agent_dispatches SET status=$1,updated_at=clock_timestamp() WHERE id=$2',
          [status, id]
        )
      await transition('awaiting-input')
      expect((await mine()).items).toMatchObject([{ stateRevision: 1, itemKey: first.itemKey }])
      await transition('running')
      await transition('awaiting-input')
      expect((await mine()).items).toMatchObject([{ stateRevision: 0 }])
      await db.applicationPool.query(
        "UPDATE project_assistant.local_dispatch_attempts SET lease_expires_at=clock_timestamp()-interval '1 minute' WHERE id=$1",
        [attempt]
      )
      const recovery = await mine()
      expect(recovery).toMatchObject({
        badgeCount: 0,
        items: [{ group: 'attention', kind: 'recovery-pending' }]
      })
      await domainTransaction(db.applicationPool, async (client) => {
        const card = await readLocalDispatchRecord(client, id, owner.subject)
        expect(card.status).toBe('recovery-pending')
        expect(await expireStaleDispatchLeasesToRecoveryPending(client)).toEqual([project.id])
      })
      expect((await mine()).items[0]?.itemKey).toBe(recovery.items[0]?.itemKey)
    } finally {
      await db.close()
    }
  }
)
