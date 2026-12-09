import {
  ConversationIdSchema,
  SubjectSchema,
  type Subject
} from '@orca-cloud/project-assistant-contract'
import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { fail } from './domain-error.js'

// Parameterized aliases below refer to the plan_versions row v.
export const roomOfPlanVersion = `JOIN project_assistant.generation_attempts ga ON ga.id=v.attempt_id
  JOIN project_assistant.turns t ON t.id=ga.turn_id`
export async function requirePlanRoom(
  client: PoolClient,
  planId: string,
  version: number,
  subject: Subject
) {
  const { rows } = await client.query(
    `SELECT t.conversation_id FROM project_assistant.plan_versions v ${roomOfPlanVersion}
    JOIN project_assistant.visible_room_members cp ON cp.conversation_id=t.conversation_id
    WHERE v.plan_id=$1 AND v.version=$2 AND cp.subject=$3`,
    [planId, version, subject]
  )
  if (!rows[0]) fail('not-found')
  return ConversationIdSchema.parse(rows[0].conversation_id)
}
export async function readPlanRoles(client: PoolClient, planId: string, owner: Subject) {
  const { rows } = await client.query(
    'SELECT executor, reviewer FROM project_assistant.plan_roles WHERE plan_id=$1',
    [planId]
  )
  return z
    .object({ executor: SubjectSchema, reviewer: SubjectSchema })
    .parse(rows[0] ?? { executor: owner, reviewer: owner })
}
export async function grantRoomMember(
  client: PoolClient,
  projectId: string,
  roomId: string,
  subject: Subject,
  callerRole: 'owner' | 'maintainer' = 'owner'
) {
  if (callerRole === 'maintainer') {
    const member = await client.query<{ status: string }>(
      `SELECT status FROM project_assistant.project_members
       WHERE project_id = $1 AND subject = $2 FOR UPDATE`,
      [projectId, subject]
    )
    if (member.rows[0]?.status !== 'active') fail('forbidden')
  } else {
    await client.query(
      `INSERT INTO project_assistant.project_members(project_id,subject,role,status)
      VALUES($1,$2,'member','active') ON CONFLICT(project_id,subject) DO UPDATE SET status='active'
      WHERE project_assistant.project_members.status='revoked'`,
      [projectId, subject]
    )
  }
  await client.query(
    `INSERT INTO project_assistant.conversation_participants(id,project_id,conversation_id,kind,subject)
    VALUES($1,$2,$3,'user',$4) ON CONFLICT DO NOTHING`,
    [randomUUID(), projectId, roomId, subject]
  )
  await client.query(
    `UPDATE project_assistant.private_room_access a SET granted=true
     FROM project_assistant.conversation_participants cp WHERE a.participant_id=cp.id
       AND cp.conversation_id=$1 AND cp.subject=$2 AND NOT a.granted`,
    [roomId, subject]
  )
}

export async function activeRoomMembers(client: PoolClient, roomId: string) {
  const { rows } = await client.query(
    `SELECT cp.subject FROM project_assistant.visible_room_members cp
    WHERE cp.conversation_id=$1 ORDER BY cp.subject`,
    [roomId]
  )
  return rows.map((row) => SubjectSchema.parse(row.subject))
}
