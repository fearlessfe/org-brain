import {
  ContributionReviewOperations as ops,
  type ContributionAction,
  type ConversationId,
  type RequestId,
  type Result,
  type Identity,
  type MemberTarget,
  type OperationInput,
  type PlanId,
  type ProjectId,
  type Subject
} from '@orca-cloud/project-assistant-contract'
import type { AccountDirectory } from '../identity/account-directory.js'
import type { Pool, PoolClient } from 'pg'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { recordProjectChange } from '../project-notifications/project-changes.js'
import { DomainError, domainResult, fail, parseCommand } from './domain-error.js'
import { requirePlan } from './plans.js'
import { requireConversation, requireProject, requireProjectRole } from './project-access.js'
import { activeRoomMembers, grantRoomMember, readPlanRoles, requirePlanRoom } from './plan-roles.js'
import {
  contributionAuthor,
  contributionPage,
  pendingDrafts,
  visibleReview
} from './contribution-evidence.js'
import { readOperationReceipt, withOperationReceipt } from './operation-receipts.js'

type Args<N extends keyof typeof ops> = { identity: Identity; input: OperationInput<N> }
type Scope = {
  projectId: ProjectId
  planId: PlanId
}

async function scopeOf(client: PoolClient, identity: Identity, scope: Scope, write = false) {
  const lock = write ? 'exclusive' : 'shared'
  const plan = await requirePlan({ client, identity, planId: scope.planId, lock })
  if (plan.projectId !== scope.projectId) fail('not-found')
  const project = await requireProject({ client, identity, projectId: plan.projectId, write, lock })
  const roomId = await requirePlanRoom(client, plan.id, plan.currentVersion, identity.subject)
  const roles = await readPlanRoles(client, plan.id, project.owner)
  return {
    owner: project.owner,
    projectId: project.id,
    planId: plan.id,
    roomId,
    currentVersion: plan.currentVersion,
    ...roles
  }
}
type Access = Awaited<ReturnType<typeof scopeOf>>
async function appendRevision(
  client: PoolClient,
  id: string,
  revision: number,
  actor: Subject,
  action: 'rate' | 'dispute' | 'resolve',
  grade: string | null,
  reason: string
) {
  const status = action === 'dispute' ? 'disputed' : grade === null ? 'withdrawn' : 'published'
  await client.query(
    `INSERT INTO project_assistant.contribution_revisions(review_id,revision,actor,action,status,grade,reason)
    VALUES($1,$2,$3,$4,$5,$6,$7)`,
    [id, revision, actor, action, status, grade, reason]
  )
}
async function ratingWrite(
  client: PoolClient,
  identity: Identity,
  access: Access,
  action: Extract<ContributionAction, { kind: 'rate' }>
) {
  const subject = await contributionAuthor(client, identity, access.planId, action)
  if (subject !== identity.subject && ![access.owner, access.reviewer].includes(identity.subject))
    fail('not-found')
  if (subject !== identity.subject) {
    await requirePlanRoom(client, access.planId, action.version, subject)
    if (!(await activeRoomMembers(client, access.roomId)).includes(subject)) fail('not-found')
  }
  return async () => {
    const { rows } = await client.query(
      `INSERT INTO project_assistant.contribution_reviews(project_id,plan_id,version,subject,evaluator,message_id,work_revision,dimension)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING id`,
      [
        access.projectId,
        access.planId,
        action.version,
        subject,
        identity.subject,
        action.source.kind === 'message' ? action.source.messageId : null,
        action.source.kind === 'work' ? action.source.revision : null,
        action.dimension
      ]
    )
    if (!rows[0]) fail('idempotency-conflict')
    await appendRevision(
      client,
      rows[0].id,
      1,
      identity.subject,
      'rate',
      action.grade,
      action.reason
    )
  }
}
async function revisionWrite(
  client: PoolClient,
  identity: Identity,
  access: Access,
  action: Extract<ContributionAction, { kind: 'resolve' | 'dispute' }>
) {
  const review = await visibleReview(
    client,
    access.projectId,
    identity.subject,
    access.planId,
    action.reviewId
  )
  if (action.kind === 'dispute') {
    if (identity.subject !== review.subject) fail('not-found')
  } else if (
    ![access.owner, access.reviewer].includes(identity.subject) ||
    [review.subject, review.evaluator].includes(identity.subject)
  )
    fail('not-found')
  return async () => {
    const expected = action.kind === 'dispute' ? 'published' : 'disputed'
    if (review.revision !== action.expectedRevision || review.status !== expected)
      fail('version-conflict', review.revision)
    await appendRevision(
      client,
      review.id,
      review.revision + 1,
      identity.subject,
      action.kind,
      action.kind === 'dispute' ? review.grade : action.grade,
      action.reason
    )
  }
}
async function expireExecutorAccess(
  client: PoolClient,
  projectId: ProjectId,
  subject: Subject,
  planId?: PlanId
) {
  await client.query(
    `UPDATE project_assistant.execution_context_grants g SET expires_at=clock_timestamp()
     FROM project_assistant.plans p WHERE p.id=g.plan_id AND p.project_id=$1 AND g.subject=$2
       AND ($3::uuid IS NULL OR p.id=$3) AND g.expires_at>clock_timestamp()`,
    [projectId, subject, planId ?? null]
  )
  await client.query(
    `UPDATE project_assistant.execution_runs SET context_digest=NULL,verdict='unverifiable',
       evidence=CASE WHEN phase='queued' THEN 'Dispatch authorization withdrawn' ELSE evidence END,
       phase=CASE WHEN phase='queued' THEN 'failed' ELSE phase END
     WHERE project_id=$1 AND actor=$2 AND ($3::uuid IS NULL OR plan_id=$3)
       AND phase IN ('queued','claimed','running')`,
    [projectId, subject, planId ?? null]
  )
}
async function resolveInvite(email: string, directory?: Pick<AccountDirectory, 'findByEmail'>) {
  if (!directory) fail('unsupported-capability')
  const subject = await directory.findByEmail(email)
  if (!subject) fail('not-found')
  return subject
}
async function prepareWrite(
  client: PoolClient,
  identity: Identity,
  access: Access,
  action: Exclude<ContributionAction, { kind: 'add-member' | 'add-member-by-email' }>
) {
  if (action.kind === 'confirm-drafts') {
    if (![access.owner, access.reviewer].includes(identity.subject)) fail('not-found')
    return async () => {
      const ids = action.selections.map((s) => s.id)
      const available = await pendingDrafts(client, access, identity.subject, { ids })
      if (available.length !== ids.length) fail('idempotency-conflict')
      for (const { id, grade } of action.selections) {
        const draft = available.find((d) => d.id === id)
        if (!draft) fail('not-found')
        const write = await ratingWrite(client, identity, access, {
          kind: 'rate',
          version: draft.version,
          source: draft.source,
          dimension: draft.dimension,
          grade,
          reason: draft.quote
        })
        await write()
      }
      await client.query(
        'UPDATE project_assistant.contribution_drafts SET confirmed=true WHERE id=ANY($1::uuid[])',
        [ids]
      )
    }
  }
  if (action.kind === 'rate') return ratingWrite(client, identity, access, action)
  if (action.kind === 'dispute' || action.kind === 'resolve')
    return revisionWrite(client, identity, access, action)
  if (identity.subject !== access.owner) fail('not-found')
  if (action.kind === 'revoke-member') {
    if (action.subject === access.owner) fail('invalid-input')
    return async () => {
      const updated = await client.query(
        `UPDATE project_assistant.project_members SET status='revoked' WHERE project_id=$1 AND subject=$2 AND role='member'`,
        [access.projectId, action.subject]
      )
      if (!updated.rowCount) fail('not-found')
      await expireExecutorAccess(client, access.projectId, action.subject)
      await client.query(
        `UPDATE project_assistant.plan_roles SET executor=CASE WHEN executor=$2 THEN $3 ELSE executor END,
        reviewer=CASE WHEN reviewer=$2 THEN $3 ELSE reviewer END WHERE project_id=$1 AND $2 IN(executor,reviewer)`,
        [access.projectId, action.subject, access.owner]
      )
    }
  }
  const members = await activeRoomMembers(client, access.roomId)
  if (!members.includes(action.executor) || !members.includes(action.reviewer))
    fail('invalid-input')
  return async () => {
    if (access.executor !== action.executor && access.executor !== access.owner)
      await expireExecutorAccess(client, access.projectId, access.executor, access.planId)
    await client.query(
      `INSERT INTO project_assistant.plan_roles(plan_id,project_id,executor,reviewer) VALUES($1,$2,$3,$4)
      ON CONFLICT(plan_id) DO UPDATE SET executor=excluded.executor,reviewer=excluded.reviewer`,
      [access.planId, access.projectId, action.executor, action.reviewer]
    )
  }
}

export function createContributionDomain(
  pool: Pool,
  directory?: Pick<AccountDirectory, 'findByEmail'>,
  modelEnabled = true
) {
  function transact<T>(run: (client: PoolClient) => Promise<T>) {
    return domainResult(() => domainTransaction(pool, run))
  }
  async function invite(
    identity: Identity,
    command: (Scope | { projectId: ProjectId; conversationId: ConversationId }) & {
      requestId: RequestId
    },
    target: MemberTarget
  ) {
    const roomShare = 'conversationId' in command
    const receipt = {
      subject: identity.subject,
      requestId: command.requestId,
      payload: command,
      operation: roomShare ? 'shareProjectRoom' : 'updateContributionReview',
      response: ops.shareProjectRoom.output,
      authorizeReplay: async () => {}
    }
    async function authorizedRoom(
      client: PoolClient
    ): Promise<{ roomId: ConversationId; callerRole: 'owner' | 'maintainer' }> {
      if ('conversationId' in command) {
        const { project } = await requireConversation({
          client,
          identity,
          conversationId: command.conversationId,
          write: true
        })
        if (project.id !== command.projectId) fail('not-found')
        const { role } = await requireProjectRole({
          client,
          identity,
          projectId: command.projectId,
          roles: ['owner', 'maintainer'],
          denyCode: 'not-found',
          write: true
        })
        return {
          roomId: command.conversationId,
          callerRole: role === 'owner' ? 'owner' : 'maintainer'
        }
      }
      const access = await scopeOf(client, identity, command, true)
      if (access.owner !== identity.subject) fail('not-found')
      return { roomId: access.roomId, callerRole: 'owner' }
    }
    async function write(resolution: Result<Subject>, expectedRoom?: ConversationId) {
      return domainTransaction(pool, async (client) => {
        const { roomId, callerRole } = await authorizedRoom(client)
        return withOperationReceipt({
          ...receipt,
          client,
          execute: async () => {
            if (expectedRoom && expectedRoom !== roomId) fail('version-conflict')
            if (resolution.kind === 'error') throw new DomainError(resolution.error)
            await grantRoomMember(client, command.projectId, roomId, resolution.value, callerRole)
            await recordProjectChange({
              client,
              projectId: command.projectId,
              kind: roomShare ? 'conversation' : 'plan'
            })
            return { ok: true }
          }
        })
      })
    }
    if ('subject' in target) return write({ kind: 'ok', value: target.subject })
    const { roomId, previous } = await domainTransaction(pool, async (client) => {
      const { roomId } = await authorizedRoom(client)
      return { roomId, previous: await readOperationReceipt({ ...receipt, client }) }
    })
    if (previous) return previous.value
    return write(await domainResult(() => resolveInvite(target.email, directory)), roomId)
  }
  return {
    shareProjectRoom: ({ identity, input: raw }: Args<'shareProjectRoom'>) =>
      domainResult(async () => {
        const input = parseCommand(ops.shareProjectRoom.input, raw)
        return invite(identity, input, input)
      }),
    getContributionReview: ({ identity, input: raw }: Args<'getContributionReview'>) =>
      transact(async (client) => {
        const input = parseCommand(ops.getContributionReview.input, raw)
        const access = await scopeOf(client, identity, input)
        const { owner, executor, reviewer, roomId, planId, projectId } = access
        const evidenceRoomId =
          input.version === undefined
            ? undefined
            : await requirePlanRoom(client, planId, input.version, identity.subject)
        const members = await activeRoomMembers(client, roomId)
        const { rows } = await client.query(
          `SELECT r.submission_revision FROM project_assistant.execution_runs r
        JOIN project_assistant.plan_work_events e ON e.plan_id=r.plan_id AND e.revision=r.submission_revision
        JOIN project_assistant.plan_versions v ON v.plan_id=e.plan_id AND v.version=e.version
        JOIN project_assistant.generation_attempts ga ON ga.id=v.attempt_id JOIN project_assistant.turns t ON t.id=ga.turn_id
        JOIN project_assistant.visible_room_members cp ON cp.conversation_id=t.conversation_id AND cp.subject=$2
        WHERE r.plan_id=$1 AND r.phase='submitted' ORDER BY submission_revision`,
          [planId, identity.subject]
        )
        const draftVersion = input.version ?? access.currentVersion
        const showDrafts = input.includeDrafts && [owner, reviewer].includes(identity.subject)
        const outstanding =
          showDrafts &&
          modelEnabled &&
          (await client.query(
            `SELECT attempts,available_at FROM project_assistant.contribution_draft_jobs j
           JOIN project_assistant.plan_work_events e USING(plan_id,revision)
           WHERE j.plan_id=$1 AND e.version=$2 AND NOT j.done ORDER BY j.revision DESC LIMIT 1`,
            [planId, draftVersion]
          ))
        const job = outstanding && outstanding.rows[0]
        return ops.getContributionReview.output.parse({
          owner,
          executor,
          reviewer,
          roomId,
          ...(evidenceRoomId && { evidenceRoomId }),
          members,
          ...(job && { draftStatus: job.attempts > 1 ? 'retrying' : 'preparing' }),
          ...(showDrafts && {
            drafts: await pendingDrafts(client, access, identity.subject, { version: draftVersion })
          }),
          automatedSubmissions: rows.map((r) => r.submission_revision),
          ...(await contributionPage(client, projectId, identity.subject, planId, input.before))
        })
      }),
    updateContributionReview: ({ identity, input: raw }: Args<'updateContributionReview'>) =>
      domainResult(async () => {
        const input = parseCommand(ops.updateContributionReview.input, raw)
        const action = input.action
        if (action.kind === 'add-member' || action.kind === 'add-member-by-email')
          return invite(identity, input, action)
        return domainTransaction(pool, async (client) => {
          const access = await scopeOf(client, identity, input, true)
          const write = await prepareWrite(client, identity, access, action)
          return withOperationReceipt({
            client,
            subject: identity.subject,
            requestId: input.requestId,
            operation: 'updateContributionReview',
            payload: input,
            response: ops.updateContributionReview.output,
            authorizeReplay: async () => {},
            execute: async () => {
              await write()
              await recordProjectChange({ client, projectId: access.projectId, kind: 'plan' })
              return { ok: true }
            }
          })
        })
      }),
    listContributionHistory: ({ identity, input: raw }: Args<'listContributionHistory'>) =>
      transact(async (client) => {
        const input = parseCommand(ops.listContributionHistory.input, raw)
        const access = await scopeOf(client, identity, input)
        await visibleReview(
          client,
          access.projectId,
          identity.subject,
          access.planId,
          input.reviewId
        )
        const { rows } = await client.query(
          `SELECT revision,actor,action AS kind,grade,reason,to_char(at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
        FROM project_assistant.contribution_revisions WHERE review_id=$1 AND ($2::int IS NULL OR revision<$2) ORDER BY revision DESC LIMIT 51`,
          [input.reviewId, input.before ?? null]
        )
        const history = rows.slice(0, 50)
        return ops.listContributionHistory.output.parse({
          history,
          nextBefore: rows.length > 50 ? history.at(-1)?.revision : null
        })
      })
  }
}
