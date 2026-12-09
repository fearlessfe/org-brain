import { randomUUID } from 'node:crypto'
import {
  OperationSchemas,
  ProjectIdSchema,
  ProjectMemberRoleSchema,
  ProjectSchema,
  type Identity,
  type OperationInput,
  type OperationOutput
} from '@orca-cloud/project-assistant-contract'
import type { Pool } from 'pg'
import { z } from 'zod'
import { isMultiMemberExecutionEnabled } from '../backend-runtime-configuration.js'
import type { AccountDirectory } from '../identity/account-directory.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { fail, parseCommand } from './domain-error.js'
import { projectColumns, ProjectRowsSchema } from './domain-rows.js'
import { readOperationReceipt, withOperationReceipt } from './operation-receipts.js'
import { requireProject } from './project-access.js'
import { invitationDigest } from './project-invitations.js'
import type { MembershipChangeRecorder } from './project-members.js'

const PreviewRowSchema = z.object({
  kind: z.enum(['email', 'token']),
  email: z.string().nullable(),
  expired: z.boolean(),
  revoked: z.boolean(),
  exhausted: z.boolean(),
  projectStatus: z.enum(['active', 'archived'])
})

const LockedInvitationSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  invitedBy: z.string().uuid(),
  kind: z.enum(['email', 'token']),
  email: z.string().nullable(),
  role: z.enum(['maintainer', 'member']),
  conversationIds: z.array(z.string().uuid()),
  maxUses: z.number().int(),
  usedCount: z.number().int(),
  expired: z.boolean(),
  revoked: z.boolean(),
  projectStatus: z.enum(['active', 'archived'])
})

export async function acceptProjectInvitation(options: {
  pool: Pool
  identity: Identity
  input: OperationInput<'acceptProjectInvitation'>
  directory?: Pick<AccountDirectory, 'get'>
  recordChange?: MembershipChangeRecorder
  multiMemberExecutionEnabled?: boolean
}): Promise<OperationOutput<'acceptProjectInvitation'>> {
  const command = parseCommand(OperationSchemas.acceptProjectInvitation.input, options.input)
  if (!(options.multiMemberExecutionEnabled ?? isMultiMemberExecutionEnabled()))
    fail('unsupported-capability')
  const hash = invitationDigest(command.token)
  const receiptConfig = {
    subject: options.identity.subject,
    requestId: command.requestId,
    operation: 'acceptProjectInvitation',
    payload: command,
    response: OperationSchemas.acceptProjectInvitation.output
  } as const
  const precheck = await domainTransaction(options.pool, async (client) => {
    const existing = await readOperationReceipt({
      ...receiptConfig,
      client,
      authorizeReplay: async (value) => {
        await requireProject({ client, identity: options.identity, projectId: value.project.id })
      }
    })
    if (existing) return { replayed: existing.value }
    const row = (
      await client.query<Record<string, unknown>>(
        `SELECT i.kind, i.target_email AS email,
                (i.expires_at <= clock_timestamp()) AS expired,
                (i.revoked_at IS NOT NULL) AS revoked,
                (i.uses_count >= i.max_uses) AS exhausted,
                p.status AS "projectStatus"
         FROM project_assistant.project_invitations i
         JOIN project_assistant.projects p ON p.id = i.project_id
         WHERE i.token_hash = $1`,
        [hash]
      )
    ).rows[0]
    if (!row) fail('not-found')
    const preview = PreviewRowSchema.parse(row)
    if (preview.projectStatus === 'archived') fail('project-archived')
    if (preview.revoked || preview.expired) fail('invitation-expired')
    if (preview.exhausted) fail('invitation-exhausted')
    return { preview }
  })
  if ('replayed' in precheck)
    return OperationSchemas.acceptProjectInvitation.output.parse(precheck.replayed)
  if (precheck.preview.kind === 'email') {
    if (!options.directory) fail('unsupported-capability')
    const account = await options.directory.get(
      options.identity.subject,
      AbortSignal.timeout(10_000)
    )
    if (
      account.status !== 'active' ||
      !account.email ||
      account.email.trim().toLowerCase() !== precheck.preview.email?.toLowerCase()
    )
      fail('forbidden')
  }
  return domainTransaction(options.pool, (client) =>
    withOperationReceipt({
      ...receiptConfig,
      client,
      authorizeReplay: async (value) => {
        await requireProject({ client, identity: options.identity, projectId: value.project.id })
      },
      execute: async () => {
        const lockedRow = (
          await client.query<Record<string, unknown>>(
            `SELECT i.id, i.project_id AS "projectId", i.invited_by AS "invitedBy", i.kind,
                    i.target_email AS email, i.role,
                    i.conversation_ids AS "conversationIds", i.max_uses AS "maxUses",
                    i.uses_count AS "usedCount",
                    (i.expires_at <= clock_timestamp()) AS expired,
                    (i.revoked_at IS NOT NULL) AS revoked,
                    p.status AS "projectStatus"
             FROM project_assistant.project_invitations i
             JOIN project_assistant.projects p ON p.id = i.project_id
             WHERE i.token_hash = $1
             FOR UPDATE OF i, p`,
            [hash]
          )
        ).rows[0]
        if (!lockedRow) fail('not-found')
        const inv = LockedInvitationSchema.parse(lockedRow)
        if (inv.projectStatus === 'archived') fail('project-archived')
        if (inv.revoked || inv.expired) fail('invitation-expired')
        if (inv.usedCount >= inv.maxUses) fail('invitation-exhausted')
        const existingMember = (
          await client.query<{ role: string; status: string }>(
            'SELECT role, status FROM project_assistant.project_members WHERE project_id = $1 AND subject = $2 FOR UPDATE',
            [inv.projectId, options.identity.subject]
          )
        ).rows[0]
        // A shared link outlives evictions; only a targeted email invitation re-admits a removed member.
        if (existingMember?.status === 'revoked' && inv.kind === 'token') fail('forbidden')
        await client.query(
          'UPDATE project_assistant.project_invitations SET uses_count = uses_count + 1 WHERE id = $1',
          [inv.id]
        )
        let effectiveRole = ProjectMemberRoleSchema.parse(inv.role)
        if (!existingMember) {
          await client.query(
            "INSERT INTO project_assistant.project_members(project_id, subject, role, status) VALUES ($1, $2, $3, 'active')",
            [inv.projectId, options.identity.subject, inv.role]
          )
        } else if (existingMember.role === 'owner') {
          effectiveRole = 'owner'
          if (existingMember.status !== 'active')
            await client.query(
              "UPDATE project_assistant.project_members SET status = 'active' WHERE project_id = $1 AND subject = $2",
              [inv.projectId, options.identity.subject]
            )
        } else {
          if (existingMember.status === 'active' && existingMember.role === 'maintainer')
            effectiveRole = 'maintainer'
          await client.query(
            "UPDATE project_assistant.project_members SET status = 'active', role = $3 WHERE project_id = $1 AND subject = $2",
            [inv.projectId, options.identity.subject, effectiveRole]
          )
        }
        const grantedRooms: string[] = []
        if (inv.conversationIds.length > 0) {
          const inviter = (
            await client.query<{ role: string; status: string }>(
              `SELECT role, status FROM project_assistant.project_members
               WHERE project_id = $1 AND subject = $2
               FOR SHARE`,
              [inv.projectId, inv.invitedBy]
            )
          ).rows[0]
          if (
            inviter?.status === 'active' &&
            (inviter.role === 'owner' || inviter.role === 'maintainer')
          ) {
            const validRooms =
              inviter.role === 'owner'
                ? await client.query<{ id: string }>(
                    'SELECT id FROM project_assistant.conversations WHERE project_id = $1 AND id = ANY($2::uuid[])',
                    [inv.projectId, inv.conversationIds]
                  )
                : await client.query<{ id: string }>(
                    `SELECT c.id
                     FROM project_assistant.conversations c
                     JOIN project_assistant.visible_room_members m
                       ON m.project_id = c.project_id
                      AND m.conversation_id = c.id
                      AND m.subject = $3
                     WHERE c.project_id = $1 AND c.id = ANY($2::uuid[])`,
                    [inv.projectId, inv.conversationIds, inv.invitedBy]
                  )
            for (const room of validRooms.rows) {
              grantedRooms.push(room.id)
              await client.query(
                `INSERT INTO project_assistant.conversation_participants(id, project_id, conversation_id, kind, subject)
                 VALUES ($1, $2, $3, 'user', $4) ON CONFLICT DO NOTHING`,
                [randomUUID(), inv.projectId, room.id, options.identity.subject]
              )
              await client.query(
                `UPDATE project_assistant.private_room_access a SET granted = true
                 FROM project_assistant.conversation_participants cp
                 WHERE a.participant_id = cp.id AND cp.conversation_id = $1 AND cp.subject = $2 AND NOT a.granted`,
                [room.id, options.identity.subject]
              )
            }
          }
        }
        const projectId = ProjectIdSchema.parse(inv.projectId)
        await options.recordChange?.({ client, projectId, kind: 'project' })
        if (grantedRooms.length > 0)
          await options.recordChange?.({ client, projectId, kind: 'conversation' })
        const projectRow = ProjectRowsSchema.parse(
          (
            await client.query<Record<string, unknown>>(
              `SELECT ${projectColumns}, pm.role AS "memberRole"
               FROM project_assistant.projects p
               JOIN project_assistant.project_members pm ON pm.project_id = p.id
               WHERE p.id = $1 AND pm.subject = $2`,
              [projectId, options.identity.subject]
            )
          ).rows
        )[0]
        if (!projectRow) fail('service-unavailable')
        const { position: _, checkout: _checkout, ...project } = projectRow
        return OperationSchemas.acceptProjectInvitation.output.parse({
          project: ProjectSchema.parse(project),
          role: effectiveRole,
          conversationIds: grantedRooms
        })
      }
    })
  )
}
