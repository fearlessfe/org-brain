import { randomUUID } from 'node:crypto'
import {
  OperationSchemas,
  WorkStateSchema,
  type Identity,
  type OperationInput,
  type WorkAction,
  type WorkStage
} from '@orca-cloud/project-assistant-contract'
import type { Pool, PoolClient } from 'pg'
import type { z } from 'zod'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { recordProjectChange } from '../project-notifications/project-changes.js'
import { domainResult, fail, parseCommand } from './domain-error.js'
import { getMessage } from './messages.js'
import { withOperationReceipt } from './operation-receipts.js'
import { readPlanRoles, requirePlanRoom, roomOfPlanVersion } from './plan-roles.js'
import { requirePlan } from './plans.js'
import { requireProject } from './project-access.js'

type State = z.infer<typeof WorkStateSchema>
type Args<N extends 'getPlanWork' | 'updatePlanWork'> = {
  identity: Identity
  input: OperationInput<N>
}

export async function readPlanWorkState(client: PoolClient, planId: string): Promise<State> {
  const { rows } = await client.query(
    `SELECT revision, version::float8, stage, task_id AS "taskId", criteria, submission
    FROM project_assistant.plan_work WHERE plan_id=$1`,
    [planId]
  )
  return WorkStateSchema.parse(
    rows[0] ?? {
      revision: 0,
      version: 0,
      stage: 'discussion',
      taskId: null,
      criteria: [],
      submission: null
    }
  )
}

function advance(state: State, action: WorkAction, version: number, currentVersion: number): State {
  const next = { ...state, revision: state.revision + 1 }
  function requireStage(...allowed: WorkStage[]) {
    if (!allowed.includes(state.stage)) fail('version-conflict', state.revision)
  }
  if (action.kind === 'self-review') return { ...next, version: state.version || version }
  switch (action.kind) {
    case 'approve':
    case 'defer':
    case 'request-changes': {
      if (version !== currentVersion || state.stage === 'accepted')
        fail('version-conflict', state.revision)
      if (
        state.taskId &&
        version <= state.version &&
        state.stage !== 'deferred' &&
        state.stage !== 'changes-requested'
      )
        fail('version-conflict', state.revision)
      if (action.kind === 'approve')
        return {
          ...next,
          version,
          stage: state.taskId ? 'ready' : 'approved',
          criteria: action.criteria,
          submission: null
        }
      return {
        ...next,
        version,
        stage: action.kind === 'defer' ? 'deferred' : 'changes-requested',
        criteria: [],
        submission: null
      }
    }
    default:
      if (version !== state.version) fail('version-conflict', state.revision)
  }
  switch (action.kind) {
    case 'create-task':
      requireStage('approved')
      if (version !== currentVersion || state.taskId) fail('version-conflict', state.revision)
      return { ...next, taskId: randomUUID(), stage: 'ready' }
    case 'start':
      requireStage('ready', 'rework')
      return { ...next, stage: 'in-progress' }
    case 'submit':
      requireStage('in-progress')
      return { ...next, stage: 'submitted', submission: next.revision }
    case 'inspect':
      requireStage('submitted')
      if (
        action.submission !== state.submission ||
        action.checks.length !== state.criteria.length ||
        action.checks.some((check, index) => check.criterion !== state.criteria[index])
      )
        fail('invalid-input')
      return {
        ...next,
        stage: action.checks.every((check) => check.passed) ? 'accepted' : 'rework'
      }
  }
}

export async function persistPlanWorkAction(
  client: PoolClient,
  state: State,
  input: {
    planId: string
    version: number
    action: WorkAction
    actor: Identity['subject']
    currentVersion: number
    contextVersion: number
    projectId: Parameters<typeof recordProjectChange>[0]['projectId']
  }
) {
  const { planId, version, action } = input
  const next = advance(state, action, version, input.currentVersion)
  await client.query(
    `INSERT INTO project_assistant.plan_work(plan_id,version,revision,stage,task_id,criteria,submission)
            VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(plan_id) DO UPDATE SET
            (version,revision,stage,task_id,criteria,submission)=(EXCLUDED.version,EXCLUDED.revision,EXCLUDED.stage,EXCLUDED.task_id,EXCLUDED.criteria,EXCLUDED.submission)`,
    [planId, next.version, next.revision, next.stage, next.taskId, next.criteria, next.submission]
  )
  await client.query(
    `INSERT INTO project_assistant.plan_work_events(plan_id,version,revision,actor,action,source_id,execution_context_version) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [
      planId,
      version,
      next.revision,
      input.actor,
      JSON.stringify(action),
      action.kind === 'self-review' ? action.messageId : null,
      action.kind === 'start' ? input.contextVersion : null
    ]
  )
  if (action.kind === 'submit') {
    for (const [position, deliverable] of (action.deliverables ?? []).entries()) {
      await client.query(
        `INSERT INTO project_assistant.plan_work_submission_deliverables(
          plan_id,submission_revision,deliverable_id,revision_id,position,role)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [
          planId,
          next.revision,
          deliverable.deliverableId,
          deliverable.revisionId,
          position,
          deliverable.role
        ]
      )
    }
  }
  if (action.kind === 'approve' || (action.kind === 'inspect' && next.stage === 'accepted')) {
    await client.query(
      'INSERT INTO project_assistant.contribution_draft_jobs(plan_id,revision) VALUES($1,$2)',
      [planId, next.revision]
    )
  }
  await recordProjectChange({ client, projectId: input.projectId, kind: 'plan' })
  return { revision: next.revision }
}

const schemas = OperationSchemas
export function createPlanWorkDomain(pool: Pool) {
  return {
    getPlanWork: ({ identity, input: raw }: Args<'getPlanWork'>) =>
      domainResult(() =>
        domainTransaction(pool, async (client) => {
          const input = parseCommand(schemas.getPlanWork.input, raw)
          const plan = await requirePlan({ client, identity, planId: input.planId, lock: 'shared' })
          const project = await requireProject({
            client,
            identity,
            projectId: plan.projectId,
            lock: 'shared'
          })
          const roles = await readPlanRoles(client, plan.id, project.owner)
          const state = await readPlanWorkState(client, plan.id)
          await requirePlanRoom(
            client,
            plan.id,
            state.version || plan.currentVersion,
            identity.subject
          )
          const delivery = input.includeDeliverySnapshot
            ? 'r.git_delivery'
            : "(r.git_delivery - 'snapshotSha')"
          const gitDelivery = input.includeDeliveryRepository
            ? `(${delivery} || jsonb_strip_nulls(jsonb_build_object('repositoryUrl',r.checkout->>'repositoryUrl')))`
            : delivery
          const { rows } = await client.query(
            `SELECT e.revision,e.version::float8,e.actor,e.execution_context_version::float8 AS "executionContextVersion",
        to_char(e.recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,e.action
        ${input.includeGitDelivery ? `, ${gitDelivery} AS "gitDelivery"` : ''}
        FROM project_assistant.plan_work_events e
        ${input.includeGitDelivery ? 'LEFT JOIN project_assistant.execution_runs r ON r.plan_id=e.plan_id AND r.submission_revision=e.revision' : ''}
        WHERE e.plan_id=$1 AND ($2::bigint IS NULL OR e.revision<$2)
        AND EXISTS (SELECT 1 FROM project_assistant.plan_versions v ${roomOfPlanVersion}
          JOIN project_assistant.visible_room_members reader ON reader.conversation_id=t.conversation_id AND reader.subject=$3
          WHERE v.plan_id=e.plan_id AND v.version=e.version)
        AND (e.source_id IS NULL OR e.actor=$3 OR $4)
        AND (e.source_id IS NULL OR EXISTS (
          SELECT 1 FROM project_assistant.messages m JOIN project_assistant.visible_room_members p
          ON p.conversation_id=m.conversation_id AND p.subject=$3 WHERE m.id=e.source_id
          AND NOT EXISTS(SELECT 1 FROM project_assistant.withdrawn_messages w WHERE w.message_id=m.id)))
        ORDER BY e.revision DESC LIMIT 51`,
            [
              plan.id,
              input.before ?? null,
              identity.subject,
              [project.owner, roles.reviewer].includes(identity.subject)
            ]
          )
          // Leave room in the desktop transport's 2 MB limit for criteria and the JSON envelope.
          let bytes = 0
          const events = []
          for (const row of rows.slice(0, 50)) {
            bytes += Buffer.byteLength(JSON.stringify(row))
            if (bytes > 1_500_000) break
            events.push(row)
          }
          return schemas.getPlanWork.output.parse({
            ...state,
            events,
            nextBefore: rows.length > events.length ? events.at(-1)?.revision : null
          })
        })
      ),
    updatePlanWork: ({ identity, input: raw }: Args<'updatePlanWork'>) =>
      domainResult(() =>
        domainTransaction(pool, async (client) => {
          const input = parseCommand(schemas.updatePlanWork.input, raw)
          const { planId, version, action } = input
          const plan = await requirePlan({ client, identity, planId })
          const project = await requireProject({
            client,
            identity,
            projectId: plan.projectId,
            write: true
          })
          if (version > plan.currentVersion) fail('not-found')
          const roomId = await requirePlanRoom(client, planId, version, identity.subject)
          const roles = await readPlanRoles(client, planId, project.owner)
          const delegate = ['create-task', 'start', 'submit'].includes(action.kind)
            ? roles.executor
            : roles.reviewer
          if (
            action.kind !== 'self-review' &&
            identity.subject !== project.owner &&
            identity.subject !== delegate
          )
            fail('not-found')
          if (action.kind === 'self-review') {
            const message = await getMessage(client, identity, { messageId: action.messageId })
            if (
              message.conversationId !== roomId ||
              message.author.kind !== 'user' ||
              message.author.subject !== identity.subject
            )
              fail('invalid-input')
          }
          return withOperationReceipt({
            client,
            subject: identity.subject,
            requestId: input.requestId,
            operation: 'updatePlanWork',
            payload: input,
            response: schemas.updatePlanWork.output,
            authorizeReplay: async () => {},
            execute: async () => {
              if (action.kind === 'submit' && action.deliverables?.length) {
                const ids = action.deliverables.map((item) => item.revisionId)
                if (
                  new Set(action.deliverables.map((item) => item.deliverableId)).size !==
                  action.deliverables.length
                ) {
                  fail('invalid-input')
                }
                const available = await client.query(
                  `SELECT d.id AS "deliverableId",r.id AS "revisionId"
                   FROM project_assistant.project_deliverables d
                   JOIN project_assistant.project_deliverable_revisions r
                     ON r.deliverable_id=d.id AND r.status='ready'
                   WHERE d.project_id=$1 AND (d.plan_id IS NULL OR d.plan_id=$2)
                     AND r.id=ANY($3::uuid[])`,
                  [project.id, planId, ids]
                )
                const valid = new Set(
                  available.rows.map((item) => `${item.deliverableId}:${item.revisionId}`)
                )
                if (
                  action.deliverables.some(
                    (item) => !valid.has(`${item.deliverableId}:${item.revisionId}`)
                  )
                ) {
                  fail('invalid-input')
                }
              }
              const state = await readPlanWorkState(client, planId)
              if (input.expectedRevision !== state.revision)
                fail('version-conflict', state.revision)
              if (action.kind === 'self-review') {
                const existing = await client.query(
                  `SELECT 1 FROM project_assistant.contribution_reviews
                   WHERE plan_id=$1 AND subject=$2 AND evaluator=subject AND message_id=$3 AND dimension=$4`,
                  [planId, identity.subject, action.messageId, action.dimension]
                )
                if (existing.rowCount) fail('idempotency-conflict')
              }
              return persistPlanWorkAction(client, state, {
                planId,
                version,
                action,
                actor: identity.subject,
                currentVersion: plan.currentVersion,
                contextVersion: project.contextVersion,
                projectId: project.id
              })
            }
          })
        })
      )
  }
}
