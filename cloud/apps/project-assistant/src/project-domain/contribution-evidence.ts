import {
  ContributionReviewOperations,
  SubjectSchema,
  type ContributionAction,
  type Identity,
  type PlanId,
  type Subject
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { fail } from './domain-error.js'
import { getMessage } from './messages.js'
import { requirePlanRoom, roomOfPlanVersion } from './plan-roles.js'

// Each query binds project ID as $1 and the current reader as $2.
const eligible = `FROM project_assistant.contribution_reviews r
 JOIN project_assistant.projects p ON p.id=r.project_id
 LEFT JOIN project_assistant.plan_roles roles ON roles.plan_id=r.plan_id
 JOIN project_assistant.plan_versions v ON v.plan_id=r.plan_id AND v.version=r.version
 ${roomOfPlanVersion}
 JOIN project_assistant.visible_room_members reader ON reader.conversation_id=t.conversation_id AND reader.subject=$2
 JOIN LATERAL (SELECT * FROM project_assistant.contribution_revisions rev WHERE rev.review_id=r.id ORDER BY revision DESC LIMIT 1) latest ON true
 WHERE r.project_id=$1 AND ($2 IN (r.subject,r.evaluator,p.owner_subject,roles.reviewer))
 AND (r.message_id IS NULL OR EXISTS(
   SELECT 1 FROM project_assistant.messages m JOIN project_assistant.visible_room_members mr ON mr.conversation_id=m.conversation_id AND mr.subject=$2
   WHERE m.id=r.message_id AND NOT EXISTS(SELECT 1 FROM project_assistant.withdrawn_messages w WHERE w.message_id=m.id)))`
const fields = `r.id,r.position::float8,r.version::float8,r.subject,r.evaluator,(r.subject=r.evaluator) AS self,
 r.dimension,CASE WHEN r.message_id IS NULL THEN jsonb_build_object('kind','work','revision',r.work_revision)
 ELSE jsonb_build_object('kind','message','messageId',r.message_id) END AS source,
 latest.revision,latest.status,latest.grade,latest.reason,to_char(latest.at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at`

export async function contributionPage(
  client: PoolClient,
  projectId: string,
  subject: Subject,
  planId: PlanId,
  before?: number
) {
  const result = await client.query(
    `SELECT ${fields} ${eligible} AND r.plan_id=$3 AND ($4::bigint IS NULL OR r.position<$4)
    ORDER BY r.position DESC LIMIT 51`,
    [projectId, subject, planId, before ?? null]
  )
  const reviews = result.rows.slice(0, 50)
  const totals = await client.query(
    `SELECT r.subject,r.dimension,latest.grade,(r.subject=r.evaluator) AS self,count(*)::float8 AS count
    ${eligible} AND latest.status='published' AND latest.grade<>'insufficient'
    GROUP BY r.subject,r.dimension,latest.grade,(r.subject=r.evaluator) ORDER BY r.subject,r.dimension,latest.grade,self`,
    [projectId, subject]
  )
  return {
    reviews,
    nextBefore: result.rows.length > 50 ? reviews.at(-1)?.position : null,
    summary: totals.rows
  }
}
export async function visibleReview(
  client: PoolClient,
  projectId: string,
  subject: Subject,
  planId: PlanId,
  id: string
) {
  const row = (
    await client.query(`SELECT ${fields} ${eligible} AND r.plan_id=$3 AND r.id=$4`, [
      projectId,
      subject,
      planId,
      id
    ])
  ).rows[0]
  if (!row) fail('not-found')
  return ContributionReviewOperations.getContributionReview.output.shape.reviews.element.parse(row)
}
export async function contributionAuthor(
  client: PoolClient,
  identity: Identity,
  planId: PlanId,
  action: Extract<ContributionAction, { kind: 'rate' }>
) {
  const roomId = await requirePlanRoom(client, planId, action.version, identity.subject)
  if (action.source.kind === 'message') {
    const message = await getMessage(client, identity, { messageId: action.source.messageId })
    if (
      message.conversationId !== roomId ||
      message.author.kind !== 'user' ||
      !['risk', 'decision'].includes(action.dimension)
    )
      fail('invalid-input')
    return message.author.subject
  }
  const result = await client.query(
    `SELECT e.actor,e.action->>'kind' AS kind FROM project_assistant.plan_work_events e
    WHERE e.plan_id=$1 AND e.revision=$2 AND e.version=$3 AND NOT EXISTS (
      SELECT 1 FROM project_assistant.execution_runs run WHERE run.plan_id=e.plan_id AND run.submission_revision=e.revision AND run.phase='submitted')`,
    [planId, action.source.revision, action.version]
  )
  const row = result.rows[0]
  if (!row) fail('not-found')
  const allowed =
    action.dimension === 'delivery'
      ? ['submit']
      : action.dimension === 'inspection'
        ? ['inspect']
        : action.dimension === 'decision'
          ? ['approve', 'defer', 'request-changes']
          : []
  if (!allowed.includes(row.kind)) fail('invalid-input')
  return SubjectSchema.parse(row.actor)
}
