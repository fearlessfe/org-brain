import { createHash, randomBytes } from 'node:crypto'
import {
  API_PREFIX,
  ConversationIdSchema,
  OperationSchemas,
  PlanIdSchema,
  SubjectSchema,
  WorkActionSchema,
  type Identity,
  type OperationInput,
  type PlanId
} from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'
import type { Pool, PoolClient } from 'pg'
import { domainTransaction } from '../postgres/domain-transaction.js'

import { readTencentConversation } from '../official-memory/read-tools.js'
import { provisionUser } from '../official-memory/provisioning.js'
import type { OfficialMemoryConfiguration } from '../official-memory/configuration.js'
import type { OfficialServiceClient } from '../official-memory/service-client.js'
import { domainResult, fail } from './domain-error.js'
import { readPlanVersion, requirePlan } from './plans.js'
import { readPlanRoles, roomOfPlanVersion } from './plan-roles.js'
import { resolveExecutionContextGrant } from './execution-context-grants.js'
import {
  recalledConversationMessages,
  searchCandidates,
  type SearchCandidate
} from './tencent-search-sources.js'
import { checkoutDefaults } from './dispatch-checkout.js'
import { ExecutionCheckoutSchema } from '@orca-cloud/project-assistant-contract'
import { requireProject } from './project-access.js'

const digest = (token: string) => createHash('sha256').update(token).digest('hex')
const activeRow = z.object({
  task: z.string().uuid(),
  criteria: z.array(z.string()),
  revision: z.number(),
  started: z.string(),
  context: z.number(),
  version: z.number(),
  latest: z.number(),
  submission: z.number().nullable()
})
async function activeTask(client: PoolClient, identity: Identity, planId: PlanId) {
  const plan = await requirePlan({ client, identity, planId })
  const project = await requireProject({ client, identity, projectId: plan.projectId })
  const roles = await readPlanRoles(client, planId, project.owner)
  if (
    (project.owner !== identity.subject && roles.executor !== identity.subject) ||
    project.status === 'archived'
  )
    fail('not-found')
  const row = (
    await client.query(
      `SELECT w.task_id AS task,w.criteria,w.submission,w.version::float8,w.revision AS latest,e.revision,
      e.recorded_at::text AS started,e.execution_context_version::float8 AS context
     FROM project_assistant.plan_work w JOIN project_assistant.plan_work_events e ON w.plan_id=e.plan_id
     WHERE w.plan_id=$1 AND w.stage='in-progress' AND e.action->>'kind'='start'
     ORDER BY e.revision DESC LIMIT 1`,
      [planId]
    )
  ).rows[0]
  if (!row) fail('not-found')
  const work = activeRow.parse(row)
  const version = await readPlanVersion({ client, identity, planId, version: work.version })
  const boundary = (
    await client.query(
      `SELECT t.conversation_id AS room FROM project_assistant.plan_versions v ${roomOfPlanVersion}
     JOIN project_assistant.messages m ON m.id=t.message_id WHERE v.plan_id=$1 AND v.version=$2`,
      [planId, work.version]
    )
  ).rows[0]
  if (!boundary) fail('not-found')
  return {
    ...work,
    plan,
    markdown: version.markdown,
    room: ConversationIdSchema.parse(boundary.room)
  }
}
type Task = Awaited<ReturnType<typeof activeTask>>
async function previousInspection(client: PoolClient, task: Task) {
  if (!task.submission) return null
  const { rows } = await client.query(
    `SELECT submit.action AS submitted, inspect.action AS inspected
     FROM project_assistant.plan_work_events submit
     JOIN project_assistant.plan_work_events inspect ON inspect.plan_id=submit.plan_id
       AND inspect.version=submit.version AND inspect.revision>submit.revision AND inspect.revision<$4
       AND inspect.action->>'kind'='inspect' AND inspect.action->>'submission'=submit.revision::text
     WHERE submit.plan_id=$1 AND submit.version=$2 AND submit.revision=$3 AND submit.action->>'kind'='submit'
     ORDER BY inspect.revision DESC LIMIT 1`,
    [task.plan.id, task.version, task.submission, task.revision]
  )
  if (!rows[0]) return null
  const submitted = WorkActionSchema.parse(rows[0].submitted)
  const inspected = WorkActionSchema.parse(rows[0].inspected)
  if (submitted.kind !== 'submit' || inspected.kind !== 'inspect') return null
  const failed = inspected.checks.filter((check) => !check.passed)
  if (!failed.length) return null
  const deliverables = submitted.deliverables?.length
    ? (
        await client.query(
          `SELECT d.title,r.id AS "revisionId",r.revision,r.file_name AS "fileName",
             r.media_type AS "mediaType",r.sha256,left(r.text_content,12000) AS "textExcerpt"
           FROM project_assistant.plan_work_submission_deliverables s
           JOIN project_assistant.project_deliverables d ON d.id=s.deliverable_id
           JOIN project_assistant.project_deliverable_revisions r ON r.id=s.revision_id
           WHERE s.plan_id=$1 AND s.submission_revision=$2 ORDER BY s.position`,
          [task.plan.id, task.submission]
        )
      ).rows
    : []
  return {
    submission: task.submission,
    artifact: submitted.artifact,
    evidence: submitted.evidence,
    ...(deliverables.length ? { deliverables } : {}),
    failedChecks: failed.map((check) => ({
      criterion: check.criterion,
      note: check.note.slice(0, 1000)
    }))
  }
}

type Memory = { config: OfficialMemoryConfiguration; services: OfficialServiceClient }

async function visibleEntries(client: PoolClient, task: Task, command: ContextCommand) {
  return (
    await client.query<{ ref: string; category: string; text: string }>(
      `SELECT entry->>'id' AS ref, entry->>'category' AS category,left(entry->>'text',$8) AS text
     FROM project_assistant.context_versions v, jsonb_array_elements(v.payload->'entries') entry
     WHERE project_id=$1 AND version=$2
       AND ($6::text IS NULL OR 'entry:'|| (entry->>'id') = $6)
       AND ($7::text IS NULL OR strpos(lower(entry->>'text'),lower($7))>0) AND (
       entry->'source'->>'kind'='manual' OR
       (entry->'source'->>'kind'='plan' AND entry->'source'->>'planId'=$4 AND entry->'source'->>'version'=$5) OR
       EXISTS(SELECT 1 FROM project_assistant.messages m WHERE m.id::text=entry->'source'->>'messageId'
          AND m.conversation_id=$3 AND NOT EXISTS(SELECT 1 FROM project_assistant.withdrawn_messages x WHERE x.message_id=m.id))) LIMIT $9`,
      [
        task.plan.projectId,
        task.context,
        task.room,
        task.plan.id,
        String(task.version),
        command.name === 'read_context_source' ? command.arguments.ref : null,
        command.name === 'search_project_context' ? command.arguments.query : null,
        command.name === 'read_context_source'
          ? 48000
          : command.name === 'get_task_context'
            ? 160
            : 500,
        command.name === 'search_project_context' ? 10 : 500
      ]
    )
  ).rows
}

export type ContextCommand =
  | { name: 'get_task_context' }
  | { name: 'search_project_context'; arguments: { query: string } }
  | { name: 'read_context_source'; arguments: { ref: string; offset: number } }

function page(text: string, offset: number) {
  const end = offset + 12000
  return { text: text.slice(offset, end), nextOffset: text.length > end ? end : null }
}

export function createExecutionContext(options: { pool: Pool; issuer: string; memory?: Memory }) {
  const { pool, memory } = options
  async function withGrant<T>(
    token: string,
    run: (client: PoolClient, task: Task, identity: Identity) => Promise<T>
  ) {
    return domainTransaction(pool, async (client) => {
      const row = await resolveExecutionContextGrant(client, digest(token))
      const identity: Identity = {
        subject: SubjectSchema.parse(row.subject),
        kind: 'project-assistant-user',
        issuer: options.issuer
      }
      const task = await activeTask(client, identity, PlanIdSchema.parse(row.plan_id))
      if (Number(row.revision) !== task.revision) fail('not-found')
      return run(client, task, identity)
    })
  }
  return {
    connectExecutionAgent: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'connectExecutionAgent'>
    }) =>
      domainResult(() =>
        domainTransaction(pool, async (client) => {
          const task = await activeTask(client, identity, PlanIdSchema.parse(input.planId))
          if (task.latest !== input.expectedRevision) fail('version-conflict', task.latest)
          const token = randomBytes(32).toString('hex')
          const grant = await client.query<{ expires_at: Date }>(
            `INSERT INTO project_assistant.execution_context_grants(plan_id,revision,subject,digest,expires_at)
           VALUES ($1,$2,$3,$4,clock_timestamp()+interval '1 hour') ON CONFLICT(plan_id) DO UPDATE SET
           (revision,subject,digest,expires_at)=(EXCLUDED.revision,EXCLUDED.subject,EXCLUDED.digest,EXCLUDED.expires_at)
           RETURNING expires_at`,
            [input.planId, task.revision, identity.subject, digest(token)]
          )
          return OperationSchemas.connectExecutionAgent.output.parse({
            token,
            endpoint: API_PREFIX + '/execution-context/mcp',
            expiresAt: z.date().parse(grant.rows[0]?.expires_at).toISOString()
          })
        })
      ),
    authorize: (token: string) => domainResult(() => withGrant(token, async () => true)),
    call: (token: string, command: ContextCommand, signal: AbortSignal) =>
      domainResult(async () => {
        let candidates: SearchCandidate[] = []
        let memoryStatus: 'available' | 'unavailable' | 'unconfigured' = memory
          ? 'unavailable'
          : 'unconfigured'
        if (command.name === 'search_project_context' && memory) {
          const binding = await withGrant(token, async (client, task, identity) => {
            const saved = await client.query(
              'SELECT 1 FROM project_assistant.tencent_proxy_tasks t,project_assistant.tencent_proxy_users u WHERE t.conversation_id=$1 AND u.subject=$2',
              [task.room, identity.subject]
            )
            if (!saved.rowCount) return null
            const user = await provisionUser({
              ...memory,
              client,
              subject: identity.subject,
              signal
            })
            return { userKey: user.userKey, conversationId: task.room }
          })
          if (binding) {
            try {
              const receipt = await readTencentConversation({
                config: memory.config,
                binding,
                query: command.arguments.query,
                signal
              })
              candidates = searchCandidates(receipt.data)
              memoryStatus = 'available'
            } catch {
              signal.throwIfAborted()
            }
          }
        }
        return withGrant(token, async (client, task) => {
          const entries = await visibleEntries(client, task, command)
          if (command.name === 'get_task_context') {
            const snapshot = (
              await client.query(
                `SELECT r.checkout, prior.id AS parent, prior.submission_revision AS submission
                 FROM project_assistant.execution_runs r
                 LEFT JOIN project_assistant.execution_runs prior
                   ON r.agent='pi' AND prior.agent='pi' AND prior.phase='submitted'
                   AND prior.host_id=r.host_id AND prior.plan_id=r.plan_id
                   AND r.rework_start->>'kind'='worktree' AND r.rework_start->>'runId'=prior.id::text
                 WHERE r.context_digest=$1`,
                [digest(token)]
              )
            ).rows[0]
            const checkout =
              snapshot?.checkout == null
                ? (await checkoutDefaults(client, task.plan.id, 'execution')).effective
                : ExecutionCheckoutSchema.parse(snapshot.checkout)
            const rework = await previousInspection(client, task)
            return {
              ...(rework ? { rework } : {}),
              ...(snapshot?.parent && {
                piParent: { runId: snapshot.parent, submission: snapshot.submission }
              }),
              ...(Object.keys(checkout).length ? { checkout } : {}),
              taskId: task.task,
              attempt: task.revision,
              planId: task.plan.id,
              version: task.version,
              contextVersion: task.context,
              title: task.plan.title,
              plan: { ref: 'plan', ...page(task.markdown, 0) },
              criteria: task.criteria,
              entries: entries.map(({ ref, category, text }) => ({
                ref: 'entry:' + ref,
                category,
                excerpt: text
              }))
            }
          }
          if (command.name === 'read_context_source') {
            if (command.arguments.ref === 'plan')
              return page(task.markdown, command.arguments.offset)
            const entry = entries.find((e) => 'entry:' + e.ref === command.arguments.ref)
            if (entry) return page(entry.text, command.arguments.offset)
            const message = await client.query<{ text: string }>(
              `SELECT text FROM project_assistant.messages m
            WHERE m.conversation_id=$1 AND m.created_at<=$2 AND 'message:'||m.id::text=$3
            AND NOT EXISTS(SELECT 1 FROM project_assistant.withdrawn_messages w WHERE w.message_id=m.id)`,
              [task.room, task.started, command.arguments.ref]
            )
            if (!message.rows[0]) fail('not-found')
            return page(message.rows[0].text, command.arguments.offset)
          }
          const messages = await recalledConversationMessages(
            client,
            task.room,
            task.started,
            command.arguments.query,
            candidates
          )
          return {
            memoryStatus,
            messages,
            entries: entries.map((e) => ({ ref: 'entry:' + e.ref, excerpt: e.text }))
          }
        })
      })
  }
}
