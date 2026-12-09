import { createHash, randomBytes, randomUUID } from 'node:crypto'
import {
  OperationSchemas,
  ProjectInvitationSchema,
  type Identity,
  type OperationInput
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { isMultiMemberExecutionEnabled } from '../backend-runtime-configuration.js'
import { fail, parseCommand } from './domain-error.js'
import { withOperationReceipt } from './operation-receipts.js'
import { requireProjectRole } from './project-access.js'
import type { MembershipChangeRecorder } from './project-members.js'

export { acceptProjectInvitation } from './project-invitation-accept.js'

const invitationColumns = `id, project_id AS "projectId", kind, target_email AS email, role,
  conversation_ids AS "conversationIds", max_uses AS "maxUses", uses_count AS "usedCount",
  to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "expiresAt",
  invited_by AS "createdBy",
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
  CASE WHEN revoked_at IS NULL THEN NULL
    ELSE to_char(revoked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END AS "revokedAt"`

export const invitationDigest = (token: string) =>
  createHash('sha256').update(token).digest('hex')

// Receipts must never persist the plaintext token.
const InvitationReceiptSchema = OperationSchemas.createProjectInvitation.output.omit({
  token: true
})

export async function createProjectInvitation(
  client: PoolClient,
  identity: Identity,
  input: OperationInput<'createProjectInvitation'>,
  recordChange?: MembershipChangeRecorder,
  multiMemberExecutionEnabled?: boolean
) {
  const command = parseCommand(OperationSchemas.createProjectInvitation.input, input)
  if (!(multiMemberExecutionEnabled ?? isMultiMemberExecutionEnabled()))
    fail('unsupported-capability')
  const { project, role } = await requireProjectRole({
    client,
    identity,
    projectId: command.projectId,
    roles: ['owner', 'maintainer'],
    write: true
  })
  // Role changes are owner-only, so maintainers may not mint maintainer seats either.
  if (command.role === 'maintainer' && role !== 'owner') fail('forbidden')
  const id = randomUUID()
  const token = randomBytes(24).toString('hex')
  const receipt = await withOperationReceipt({
    client,
    subject: identity.subject,
    requestId: command.requestId,
    operation: 'createProjectInvitation',
    payload: command,
    response: InvitationReceiptSchema,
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
      const conversationIds = [...new Set(command.conversationIds ?? [])]
      if (conversationIds.length > 0) {
        const rooms = await client.query<{ count: string }>(
          `SELECT count(*)::text AS count
           FROM project_assistant.conversations c
           JOIN project_assistant.visible_room_members m
             ON m.conversation_id = c.id AND m.subject = $2
           WHERE c.project_id = $1 AND c.id = ANY($3::uuid[])`,
          [project.id, identity.subject, conversationIds]
        )
        if (Number(rooms.rows[0]?.count ?? 0) !== conversationIds.length) fail('not-found')
      }
      const email =
        command.target.kind === 'email' ? command.target.email.trim().toLowerCase() : null
      const maxUses = command.target.kind === 'email' ? 1 : command.target.maxUses
      const inserted = await client.query<Record<string, unknown>>(
        `INSERT INTO project_assistant.project_invitations(
           id, project_id, kind, target_email, token_hash, role, conversation_ids, max_uses, expires_at, invited_by
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7::uuid[], $8, clock_timestamp() + ($9::int * interval '1 second'), $10
         )
         RETURNING ${invitationColumns}`,
        [
          id,
          project.id,
          command.target.kind,
          email,
          invitationDigest(token),
          command.role,
          conversationIds,
          maxUses,
          command.expiresInSeconds,
          identity.subject
        ]
      )
      await recordChange?.({ client, projectId: project.id, kind: 'project' })
      return { invitation: ProjectInvitationSchema.parse(inserted.rows[0]) }
    }
  })
  if (receipt.invitation.id === id)
    return OperationSchemas.createProjectInvitation.output.parse({ ...receipt, token })
  // Replay: the original token was never stored, so rotate to a fresh one for the same invitation.
  const rotated = await client.query<Record<string, unknown>>(
    `UPDATE project_assistant.project_invitations SET token_hash = $3
     WHERE id = $1 AND project_id = $2 AND revoked_at IS NULL
     RETURNING ${invitationColumns}`,
    [receipt.invitation.id, project.id, invitationDigest(token)]
  )
  if (!rotated.rows[0]) fail('invitation-expired')
  return OperationSchemas.createProjectInvitation.output.parse({
    invitation: ProjectInvitationSchema.parse(rotated.rows[0]),
    token
  })
}

export async function listProjectInvitations(
  client: PoolClient,
  identity: Identity,
  input: OperationInput<'listProjectInvitations'>
) {
  const command = parseCommand(OperationSchemas.listProjectInvitations.input, input)
  await requireProjectRole({
    client,
    identity,
    projectId: command.projectId,
    roles: ['owner', 'maintainer'],
    lock: 'shared'
  })
  const rows = await client.query<Record<string, unknown>>(
    `SELECT ${invitationColumns}
     FROM project_assistant.project_invitations
     WHERE project_id = $1
       AND ($2::boolean OR (revoked_at IS NULL AND expires_at > clock_timestamp() AND uses_count < max_uses))
     ORDER BY created_at DESC, id DESC`,
    [command.projectId, Boolean(command.includeInactive)]
  )
  return OperationSchemas.listProjectInvitations.output.parse({
    projectId: command.projectId,
    items: z.array(ProjectInvitationSchema).parse(rows.rows)
  })
}

export async function revokeProjectInvitation(
  client: PoolClient,
  identity: Identity,
  input: OperationInput<'revokeProjectInvitation'>,
  recordChange?: MembershipChangeRecorder
) {
  const command = parseCommand(OperationSchemas.revokeProjectInvitation.input, input)
  await requireProjectRole({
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
    operation: 'revokeProjectInvitation',
    payload: command,
    response: OperationSchemas.revokeProjectInvitation.output,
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
      const updated = await client.query<Record<string, unknown>>(
        `UPDATE project_assistant.project_invitations
         SET revoked_at = COALESCE(revoked_at, clock_timestamp())
         WHERE id = $1 AND project_id = $2
         RETURNING ${invitationColumns}`,
        [command.invitationId, command.projectId]
      )
      if (!updated.rows[0]) fail('not-found')
      await recordChange?.({ client, projectId: command.projectId, kind: 'project' })
      return OperationSchemas.revokeProjectInvitation.output.parse({
        invitation: ProjectInvitationSchema.parse(updated.rows[0])
      })
    }
  })
}
