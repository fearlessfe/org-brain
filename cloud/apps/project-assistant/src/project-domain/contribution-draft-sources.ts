import {
  MessageIdSchema,
  PlanIdSchema,
  SubjectSchema,
  WorkActionSchema,
  type ContributionDraft,
  type Identity
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { conversationColumns, PositionedConversationSchema } from './domain-rows.js'
import { activeRoomMembers, readPlanRoles, requirePlanRoom } from './plan-roles.js'
import { requireConversation } from './project-access.js'
import { fail } from './domain-error.js'

export const DraftJobSchema = z.object({
  planId: PlanIdSchema,
  revision: z.number().int().positive(),
  attempts: z.number().int().positive()
})
export type DraftJob = z.infer<typeof DraftJobSchema>
export type DraftEvidence = Pick<ContributionDraft, 'source' | 'subject'> & {
  dimensions: ContributionDraft['dimension'][]
  passages: string[]
}

export async function draftSources(client: PoolClient, job: DraftJob, issuer: string) {
  const { rows } = await client.query(
    'SELECT actor,version::float8,action FROM project_assistant.plan_work_events WHERE plan_id=$1 AND revision=$2',
    [job.planId, job.revision]
  )
  const event = z
    .object({ actor: SubjectSchema, version: z.number(), action: WorkActionSchema })
    .parse(rows[0])
  const identity: Identity = { kind: 'project-assistant-user', issuer, subject: event.actor }
  const roomId = await requirePlanRoom(client, job.planId, event.version, event.actor)
  const { project } = await requireConversation({
    client,
    identity,
    conversationId: roomId,
    write: true
  })
  const { reviewer } = await readPlanRoles(client, job.planId, project.owner)
  if (event.actor !== project.owner && event.actor !== reviewer) fail('not-found')
  const conversation = PositionedConversationSchema.parse(
    (
      await client.query(
        `SELECT ${conversationColumns} FROM project_assistant.conversations c WHERE c.id=$1`,
        [roomId]
      )
    ).rows[0]
  )
  const evidence: DraftEvidence[] = []
  const work = (
    revision: number,
    subject: ContributionDraft['subject'],
    dimension: ContributionDraft['dimension'],
    passages: string[]
  ) =>
    evidence.push({
      source: { kind: 'work', revision },
      subject,
      dimensions: [dimension],
      passages
    })
  if (event.action.kind === 'approve') {
    work(job.revision, event.actor, 'decision', [event.action.reason, ...event.action.criteria])
    const messages = await client.query(
      `SELECT m.id, author.subject, left(m.text, 3000) AS text
       FROM project_assistant.plan_versions v
       JOIN project_assistant.context_snapshots s ON s.id=v.snapshot_id
       CROSS JOIN LATERAL jsonb_array_elements((s.payload->'history') || jsonb_build_array(s.payload->'currentMessage')) ref
       JOIN project_assistant.messages m ON m.id=(ref->>'id')::uuid AND m.conversation_id=$3
       JOIN project_assistant.visible_room_members author ON author.id=m.participant_id
       WHERE v.plan_id=$1 AND v.version=$2 AND NOT EXISTS(
         SELECT 1 FROM project_assistant.withdrawn_messages w WHERE w.message_id=m.id)
       ORDER BY m.sequence DESC LIMIT 32`,
      [job.planId, event.version, roomId]
    )
    for (const row of messages.rows) {
      evidence.push({
        source: { kind: 'message', messageId: MessageIdSchema.parse(row.id) },
        subject: SubjectSchema.parse(row.subject),
        dimensions: ['risk', 'decision'],
        passages: [row.text]
      })
    }
  } else if (event.action.kind === 'inspect' && event.action.checks.every((c) => c.passed)) {
    work(
      job.revision,
      event.actor,
      'inspection',
      event.action.checks.map((check) => check.note)
    )
    const submission = (
      await client.query(
        `SELECT e.actor,e.action FROM project_assistant.plan_work_events e WHERE e.plan_id=$1 AND e.version=$2 AND e.revision=$3
       AND NOT EXISTS(SELECT 1 FROM project_assistant.execution_runs r WHERE r.plan_id=e.plan_id AND r.submission_revision=e.revision)`,
        [job.planId, event.version, event.action.submission]
      )
    ).rows[0]
    if (submission) {
      const action = WorkActionSchema.parse(submission.action)
      const member = SubjectSchema.parse(submission.actor)
      if (action.kind === 'submit' && (await activeRoomMembers(client, roomId)).includes(member))
        work(event.action.submission, member, 'delivery', [action.artifact, action.evidence])
    }
  }
  return { conversation, evidence, projectId: project.id }
}
