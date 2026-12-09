import {
  MemberSchema,
  OperationSchemas,
  ProjectMemberRoleSchema,
  SubjectSchema,
  type Identity,
  type OperationInput,
  type ProjectId
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { isMultiMemberExecutionEnabled } from '../backend-runtime-configuration.js'
import { fail, parseCommand } from './domain-error.js'
import { withOperationReceipt } from './operation-receipts.js'
import { requireConversation, requireProjectMember, requireProjectRole } from './project-access.js'
import type { ProjectChangeRecorder } from './projects.js'

const MemberTargetRowSchema = z.object({
  role: ProjectMemberRoleSchema,
  status: z.enum(['active', 'revoked'])
})

const RoomParticipantRowSchema = z.object({
  id: z.string().uuid(),
  isGeneral: z.boolean(),
  isWorkspaceAgent: z.boolean()
})

export type MembershipChangeRecorder = (input: {
  client: PoolClient
  projectId: ProjectId
  kind: 'project' | 'conversation'
}) => Promise<void>

export async function listProjectMembers(
  client: PoolClient,
  identity: Identity,
  input: OperationInput<'listProjectMembers'>
) {
  const command = parseCommand(OperationSchemas.listProjectMembers.input, input)
  const { project, role } = await requireProjectMember({
    client,
    identity,
    projectId: command.projectId,
    lock: 'shared'
  })
  const rows = await client.query<Record<string, unknown>>(
    `SELECT project_id AS "projectId", subject, role, status
     FROM project_assistant.project_members
     WHERE project_id = $1 AND ($2::boolean OR status = 'active')
     ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'maintainer' THEN 1 ELSE 2 END, subject`,
    [project.id, Boolean(command.includeRevoked)]
  )
  return OperationSchemas.listProjectMembers.output.parse({
    projectId: project.id,
    owner: project.owner,
    myRole: role,
    members: z.array(MemberSchema).parse(rows.rows)
  })
}

export async function updateProjectMemberRole(
  client: PoolClient,
  identity: Identity,
  input: OperationInput<'updateProjectMemberRole'>,
  recordChange?: ProjectChangeRecorder | MembershipChangeRecorder,
  multiMemberExecutionEnabled?: boolean
) {
  const command = parseCommand(OperationSchemas.updateProjectMemberRole.input, input)
  if (!(multiMemberExecutionEnabled ?? isMultiMemberExecutionEnabled()))
    fail('unsupported-capability')
  const { project } = await requireProjectRole({
    client,
    identity,
    projectId: command.projectId,
    roles: ['owner'],
    write: true
  })
  return withOperationReceipt({
    client,
    subject: identity.subject,
    requestId: command.requestId,
    operation: 'updateProjectMemberRole',
    payload: command,
    response: OperationSchemas.updateProjectMemberRole.output,
    authorizeReplay: async () => {
      await requireProjectRole({
        client,
        identity,
        projectId: command.projectId,
        roles: ['owner'],
        write: true
      })
    },
    execute: async () => {
      const targetResult = await client.query<Record<string, unknown>>(
        `SELECT role, status FROM project_assistant.project_members
         WHERE project_id = $1 AND subject = $2 FOR UPDATE`,
        [project.id, command.subject]
      )
      if (!targetResult.rows[0]) fail('not-found')
      const target = MemberTargetRowSchema.parse(targetResult.rows[0])
      if (target.status !== 'active') fail('not-found')
      // Preserve the single/last-owner invariant regardless of caller parameters.
      if (target.role === 'owner') fail('forbidden')
      if (target.role !== command.role) {
        await client.query(
          'UPDATE project_assistant.project_members SET role = $3 WHERE project_id = $1 AND subject = $2',
          [project.id, command.subject, command.role]
        )
        await recordChange?.({ client, projectId: project.id, kind: 'project' })
      }
      return OperationSchemas.updateProjectMemberRole.output.parse({
        member: {
          projectId: project.id,
          subject: command.subject,
          role: command.role,
          status: 'active'
        }
      })
    }
  })
}

export async function removeProjectMember(
  client: PoolClient,
  identity: Identity,
  input: OperationInput<'removeProjectMember'>,
  recordChange?: ProjectChangeRecorder | MembershipChangeRecorder
) {
  const command = parseCommand(OperationSchemas.removeProjectMember.input, input)
  const { project, role } = await requireProjectRole({
    client,
    identity,
    projectId: command.projectId,
    roles: ['owner', 'maintainer'],
    write: true
  })
  return withOperationReceipt({
    client,
    subject: identity.subject,
    requestId: command.requestId,
    operation: 'removeProjectMember',
    payload: command,
    response: OperationSchemas.removeProjectMember.output,
    authorizeReplay: async () => {
      await requireProjectRole({
        client,
        identity,
        projectId: command.projectId,
        roles: ['owner', 'maintainer'],
        write: true
      })
    },
    execute: async () => {
      const targetResult = await client.query<Record<string, unknown>>(
        `SELECT role, status FROM project_assistant.project_members
         WHERE project_id = $1 AND subject = $2 FOR UPDATE`,
        [project.id, command.subject]
      )
      if (!targetResult.rows[0]) fail('not-found')
      const target = MemberTargetRowSchema.parse(targetResult.rows[0])
      if (target.role === 'owner') fail('forbidden')
      if (role === 'maintainer' && target.role !== 'member') fail('forbidden')
      if (target.status === 'active') {
        await client.query(
          "UPDATE project_assistant.project_members SET status = 'revoked' WHERE project_id = $1 AND subject = $2",
          [project.id, command.subject]
        )
        await client.query(
          `UPDATE project_assistant.plan_roles
           SET executor = CASE WHEN executor = $2 THEN $3 ELSE executor END,
               reviewer = CASE WHEN reviewer = $2 THEN $3 ELSE reviewer END
           WHERE project_id = $1 AND $2 IN (executor, reviewer)`,
          [project.id, command.subject, project.owner]
        )
        await recordChange?.({ client, projectId: project.id, kind: 'project' })
      }
      return OperationSchemas.removeProjectMember.output.parse({
        projectId: project.id,
        subject: command.subject,
        revoked: true
      })
    }
  })
}

export async function listProjectRoomMembers(
  client: PoolClient,
  identity: Identity,
  input: OperationInput<'listProjectRoomMembers'>
) {
  const command = parseCommand(OperationSchemas.listProjectRoomMembers.input, input)
  const { project } = await requireConversation({
    client,
    identity,
    conversationId: command.conversationId,
    lock: 'shared'
  })
  if (project.id !== command.projectId) fail('not-found')
  await requireProjectRole({
    client,
    identity,
    projectId: command.projectId,
    roles: ['owner', 'maintainer'],
    lock: 'shared'
  })
  const rows = await client.query<{ subject: string }>(
    `SELECT subject FROM project_assistant.visible_room_members
     WHERE conversation_id = $1 ORDER BY subject`,
    [command.conversationId]
  )
  return OperationSchemas.listProjectRoomMembers.output.parse({
    projectId: command.projectId,
    conversationId: command.conversationId,
    members: rows.rows.map((row) => SubjectSchema.parse(row.subject))
  })
}

export async function revokeProjectRoomAccess(
  client: PoolClient,
  identity: Identity,
  input: OperationInput<'revokeProjectRoomAccess'>,
  recordChange?: MembershipChangeRecorder
) {
  const command = parseCommand(OperationSchemas.revokeProjectRoomAccess.input, input)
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
    write: true
  })
  return withOperationReceipt({
    client,
    subject: identity.subject,
    requestId: command.requestId,
    operation: 'revokeProjectRoomAccess',
    payload: command,
    response: OperationSchemas.revokeProjectRoomAccess.output,
    authorizeReplay: async () => {
      const replay = await requireConversation({
        client,
        identity,
        conversationId: command.conversationId,
        write: true
      })
      if (replay.project.id !== command.projectId) fail('not-found')
      await requireProjectRole({
        client,
        identity,
        projectId: command.projectId,
        roles: ['owner', 'maintainer'],
        write: true
      })
    },
    execute: async () => {
      if (command.subject === project.owner) fail('forbidden')
      const peer = await client.query<{ role: string }>(
        'SELECT role FROM project_assistant.project_members WHERE project_id = $1 AND subject = $2 FOR SHARE',
        [project.id, command.subject]
      )
      if (peer.rows[0]?.role === 'owner') fail('forbidden')
      if (
        role === 'maintainer' &&
        command.subject !== identity.subject &&
        peer.rows[0]?.role === 'maintainer'
      )
        fail('forbidden')
      const target = await client.query<Record<string, unknown>>(
        `SELECT cp.id, c.is_general AS "isGeneral", c.is_workspace_agent AS "isWorkspaceAgent"
         FROM project_assistant.conversation_participants cp
         JOIN project_assistant.conversations c ON c.id = cp.conversation_id
         WHERE cp.conversation_id = $1 AND cp.project_id = $2 AND cp.kind = 'user' AND cp.subject = $3
         FOR UPDATE OF cp`,
        [command.conversationId, command.projectId, command.subject]
      )
      if (!target.rows[0]) fail('not-found')
      const participant = RoomParticipantRowSchema.parse(target.rows[0])
      if (participant.isGeneral || participant.isWorkspaceAgent) fail('invalid-input')
      await client.query(
        `INSERT INTO project_assistant.private_room_access(participant_id, granted)
         VALUES ($1, false)
         ON CONFLICT (participant_id) DO UPDATE SET granted = false`,
        [participant.id]
      )
      await recordChange?.({ client, projectId: project.id, kind: 'conversation' })
      return OperationSchemas.revokeProjectRoomAccess.output.parse({ ok: true })
    }
  })
}
