import {
  ProjectIdSchema,
  ProjectMemberRoleSchema,
  type ConversationId,
  type Identity,
  type ProjectId,
  type ProjectMemberRole
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { fail } from './domain-error.js'
import { PositionedProjectSchema, projectColumns } from './domain-rows.js'

export type ProjectLock = 'shared' | 'exclusive'

const MemberProjectRowSchema = PositionedProjectSchema.extend({
  memberRole: ProjectMemberRoleSchema
})

export async function requireProjectMember(input: {
  client: PoolClient
  identity: Identity
  projectId: ProjectId
  write?: boolean
  lock?: ProjectLock
}) {
  const result = await input.client.query<Record<string, unknown>>(
    `SELECT ${projectColumns}, pm.role AS "memberRole" FROM project_assistant.projects p
     JOIN project_assistant.project_members pm ON pm.project_id = p.id
     WHERE p.id = $1 AND pm.subject = $2 AND pm.status = 'active'
     FOR ${input.lock === 'shared' && !input.write ? 'SHARE' : 'UPDATE'} OF p FOR SHARE OF pm`,
    [input.projectId, input.identity.subject]
  )
  if (result.rows.length === 0) fail('not-found')
  const { memberRole, ...project } = MemberProjectRowSchema.parse(result.rows[0])
  if (input.write && project.status === 'archived') fail('project-archived')
  return { project: PositionedProjectSchema.parse(project), role: memberRole }
}

export async function requireProjectRole(input: {
  client: PoolClient
  identity: Identity
  projectId: ProjectId
  roles: readonly ProjectMemberRole[]
  denyCode?: 'forbidden' | 'not-found'
  write?: boolean
  lock?: ProjectLock
}) {
  const { project, role } = await requireProjectMember(input)
  if (!input.roles.includes(role)) fail(input.denyCode ?? 'forbidden')
  return { project, role }
}

export async function requireProject(input: {
  client: PoolClient
  identity: Identity
  projectId: ProjectId
  write?: boolean
  lock?: ProjectLock
}) {
  const { project } = await requireProjectMember(input)
  return project
}

export async function requireConversation(input: {
  client: PoolClient
  identity: Identity
  conversationId: ConversationId
  write?: boolean
  lock?: ProjectLock
}) {
  const result = await input.client.query<Record<string, unknown>>(
    `SELECT c.project_id AS "projectId", c.is_workspace_agent AS "workspaceAgent" FROM project_assistant.conversations c
     JOIN project_assistant.visible_room_members cp ON cp.conversation_id = c.id
     WHERE c.id = $1 AND cp.kind = 'user' AND cp.subject = $2`,
    [input.conversationId, input.identity.subject]
  )
  if (result.rows.length === 0) fail('not-found')
  const { projectId, workspaceAgent } = z
    .object({ projectId: ProjectIdSchema, workspaceAgent: z.boolean() })
    .parse(result.rows[0])
  const project = await requireProject({ ...input, projectId })
  // Recheck participation after acquiring the project lock used by membership mutations.
  const participant = await input.client.query<Record<string, unknown>>(
    `SELECT id FROM project_assistant.visible_room_members
     WHERE conversation_id = $1 AND kind = 'user' AND subject = $2 FOR SHARE`,
    [input.conversationId, input.identity.subject]
  )
  if (participant.rows.length === 0) fail('not-found')
  return {
    project,
    workspaceAgent,
    participantId: z.object({ id: z.string().uuid() }).parse(participant.rows[0]).id
  }
}
