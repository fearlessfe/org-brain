import { createHash, randomUUID } from 'node:crypto'
import {
  API_PREFIX,
  IdentitySchema,
  OperationSchemas,
  ProjectSchema,
  type Result
} from '@orca-cloud/project-assistant-contract'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createTestDatabase } from '../../test-support/project-database.js'
import { createProjectDomainRoutes } from '../http/project-domain-routes.js'
import { applyMigrations } from '../postgres/apply-migrations.js'
import { migrations } from '../postgres/migrations.js'
import { createProjectDomain } from './project-domain.js'

function idFor(subject = randomUUID()) {
  return IdentitySchema.parse({
    kind: 'project-assistant-user',
    issuer: 'http://localhost/auth/v1',
    subject
  })
}

function ok<T>(result: Result<T>): T {
  if (result.kind === 'error') throw new Error(result.error.code)
  return result.value
}

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'Track 2A member roles, invitations, and room access',
  () => {
    let database: Awaited<ReturnType<typeof createTestDatabase>>
    const emailMap = new Map<string, { email?: string; status: 'active' | 'inactive' }>()
    const directoryGet = vi.fn(async (subject: string) => {
      const entry = emailMap.get(subject)
      return {
        displayName: entry?.email ?? `Orca ${subject}`,
        email: entry?.email,
        status: entry?.status ?? ('active' as const),
        checkedAt: new Date().toISOString()
      }
    })
    let domain: ReturnType<typeof createProjectDomain>

    beforeAll(async () => {
      database = await createTestDatabase()
      await applyMigrations(
        database.pool,
        migrations.filter((m) => m.version < 40)
      )
      // Seed a v39 project and member to test migration 040 role backfill.
      const legacyProjectId = randomUUID()
      const legacyOwner = randomUUID()
      const legacyMember = randomUUID()
      await database.pool.query(
        `INSERT INTO project_assistant.projects(id, owner_subject, name) VALUES ($1, $2, 'Legacy')`,
        [legacyProjectId, legacyOwner]
      )
      await database.pool.query(
        `INSERT INTO project_assistant.project_members(project_id, subject, role)
         VALUES ($1, $2, 'owner'), ($1, $3, 'member')`,
        [legacyProjectId, legacyOwner, legacyMember]
      )
      await database.migrate()
      const backfilled = await database.pool.query<{ subject: string; role: string }>(
        'SELECT subject, role FROM project_assistant.project_members WHERE project_id = $1 ORDER BY role',
        [legacyProjectId]
      )
      expect(backfilled.rows).toEqual([
        { subject: legacyMember, role: 'member' },
        { subject: legacyOwner, role: 'owner' }
      ])
      domain = createProjectDomain({
        pool: database.applicationPool,
        assertProjectCanArchive: async () => {},
        directory: { get: directoryGet }
      })
    })

    afterAll(async () => {
      await database?.close()
    })

    it('supports opt-in includeRole, email/token invitations, role permissions, room access, and last-owner protection', async () => {
      const owner = idFor()
      const maintainer = idFor()
      const member = idFor()
      const outsider = idFor()

      emailMap.set(maintainer.subject, { email: 'Maintainer@Example.Test', status: 'active' })
      emailMap.set(member.subject, { email: 'Member@Example.Test', status: 'active' })
      emailMap.set(outsider.subject, { email: 'Outsider@Example.Test', status: 'active' })

      const project = ok(
        await domain.createProject({
          identity: owner,
          input: { requestId: randomUUID(), name: 'Multi-member Workspace' }
        })
      )
      const privateRoom = ok(
        await domain.createConversation({
          identity: owner,
          input: { requestId: randomUUID(), projectId: project.id, title: 'Private Room' }
        })
      )
      const secretRoom = ok(
        await domain.createConversation({
          identity: owner,
          input: { requestId: randomUUID(), projectId: project.id, title: 'Owner Only Room' }
        })
      )

      // Opt-in includeRole omits memberRole unless requested.
      const withoutRole = ok(await domain.listProjects({ identity: owner, input: {} })).items.find(
        (p) => p.id === project.id
      )
      expect(ProjectSchema.parse(withoutRole)).not.toHaveProperty('memberRole')
      const withRole = ok(
        await domain.listProjects({ identity: owner, input: { includeRole: true } })
      ).items.find((p) => p.id === project.id)
      expect(withRole?.memberRole).toBe('owner')

      // Email invitation verifies token hashing, email match, idempotent replay, and private room grant.
      const emailInvite = ok(
        await domain.createProjectInvitation({
          identity: owner,
          input: {
            projectId: project.id,
            requestId: randomUUID(),
            target: { kind: 'email', email: 'maintainer@example.test' },
            role: 'maintainer',
            conversationIds: [privateRoom.id]
          }
        })
      )
      expect(emailInvite.invitation.kind).toBe('email')
      expect(emailInvite.invitation.email).toBe('maintainer@example.test')
      expect(emailInvite.invitation.conversationIds).toEqual([privateRoom.id])

      const storedHash = await database.pool.query<{ token_hash: string }>(
        'SELECT token_hash FROM project_assistant.project_invitations WHERE id = $1',
        [emailInvite.invitation.id]
      )
      expect(storedHash.rows[0]?.token_hash).toBe(
        createHash('sha256').update(emailInvite.token).digest('hex')
      )

      expect(
        await domain.acceptProjectInvitation({
          identity: outsider,
          input: { token: emailInvite.token, requestId: randomUUID() }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'forbidden' } })

      const callsBeforeAccept = directoryGet.mock.calls.length
      const acceptReqId = randomUUID()
      const accepted = ok(
        await domain.acceptProjectInvitation({
          identity: maintainer,
          input: { token: emailInvite.token, requestId: acceptReqId }
        })
      )
      expect(accepted.role).toBe('maintainer')
      expect(accepted.project.memberRole).toBe('maintainer')
      expect(accepted.conversationIds).toEqual([privateRoom.id])
      expect(directoryGet.mock.calls.length).toBe(callsBeforeAccept + 1)

      // Idempotent replay succeeds without re-calling directory or consuming another use.
      expect(
        ok(
          await domain.acceptProjectInvitation({
            identity: maintainer,
            input: { token: emailInvite.token, requestId: acceptReqId }
          })
        )
      ).toEqual(accepted)
      expect(directoryGet.mock.calls.length).toBe(callsBeforeAccept + 1)

      // Single-use invite is now exhausted.
      expect(
        await domain.acceptProjectInvitation({
          identity: maintainer,
          input: { token: emailInvite.token, requestId: randomUUID() }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'invitation-exhausted' } })

      // Maintainer can manage repositories, create invitations, list room members for visible rooms, and cannot archive or change roles.
      const repos = ok(
        await domain.updateProjectRepositoryItems({
          identity: maintainer,
          input: {
            projectId: project.id,
            requestId: randomUUID(),
            expectedRevision: 1,
            items: [{ repositoryUrl: 'https://github.com/acme/core.git', description: 'Core' }]
          }
        })
      )
      expect(repos.revision).toBe(2)
      expect(
        await domain.updateProject({
          identity: maintainer,
          input: {
            projectId: project.id,
            requestId: randomUUID(),
            expectedRevision: 2,
            change: { kind: 'archive' }
          }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'forbidden' } })

      const linkInvite = ok(
        await domain.createProjectInvitation({
          identity: maintainer,
          input: {
            projectId: project.id,
            requestId: randomUUID(),
            target: { kind: 'token', maxUses: 1 },
            role: 'member',
            conversationIds: [privateRoom.id]
          }
        })
      )
      const memberAccepted = ok(
        await domain.acceptProjectInvitation({
          identity: member,
          input: { token: linkInvite.token, requestId: randomUUID() }
        })
      )
      expect(memberAccepted.role).toBe('member')

      // Member role restrictions.
      expect(
        await domain.createProjectInvitation({
          identity: member,
          input: {
            projectId: project.id,
            requestId: randomUUID(),
            target: { kind: 'token', maxUses: 1 }
          }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'forbidden' } })
      expect(
        await domain.updateProjectMemberRole({
          identity: maintainer,
          input: {
            projectId: project.id,
            requestId: randomUUID(),
            subject: member.subject,
            role: 'maintainer'
          }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'forbidden' } })

      // Last-owner invariant & maintainer role boundaries.
      expect(
        await domain.updateProjectMemberRole({
          identity: owner,
          input: {
            projectId: project.id,
            requestId: randomUUID(),
            subject: owner.subject,
            role: 'member'
          }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'forbidden' } })
      expect(
        await domain.removeProjectMember({
          identity: owner,
          input: { projectId: project.id, requestId: randomUUID(), subject: owner.subject }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'forbidden' } })
      expect(
        await domain.removeProjectMember({
          identity: maintainer,
          input: { projectId: project.id, requestId: randomUUID(), subject: owner.subject }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'forbidden' } })

      // Owner promotes member -> maintainer; another maintainer cannot remove or revoke room access of peer maintainer or owner.
      expect(
        ok(
          await domain.updateProjectMemberRole({
            identity: owner,
            input: {
              projectId: project.id,
              requestId: randomUUID(),
              subject: member.subject,
              role: 'maintainer'
            }
          })
        ).member.role
      ).toBe('maintainer')
      expect(
        await domain.removeProjectMember({
          identity: maintainer,
          input: { projectId: project.id, requestId: randomUUID(), subject: member.subject }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'forbidden' } })
      expect(
        await domain.revokeProjectRoomAccess({
          identity: maintainer,
          input: {
            projectId: project.id,
            conversationId: privateRoom.id,
            subject: member.subject,
            requestId: randomUUID()
          }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'forbidden' } })
      expect(
        await domain.revokeProjectRoomAccess({
          identity: maintainer,
          input: {
            projectId: project.id,
            conversationId: privateRoom.id,
            subject: owner.subject,
            requestId: randomUUID()
          }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'forbidden' } })

      // Invitation created while member is maintainer does not grant privateRoom after demotion.
      const staleRoomInvite = ok(
        await domain.createProjectInvitation({
          identity: member,
          input: {
            projectId: project.id,
            requestId: randomUUID(),
            target: { kind: 'token', maxUses: 1 },
            role: 'member',
            conversationIds: [privateRoom.id]
          }
        })
      )

      // Owner demotes member back -> member; staleRoomInvite no longer grants privateRoom, and maintainer can now manage room access and remove member.
      ok(
        await domain.updateProjectMemberRole({
          identity: owner,
          input: {
            projectId: project.id,
            requestId: randomUUID(),
            subject: member.subject,
            role: 'member'
          }
        })
      )
      const lateInvitee = idFor()
      const acceptedStale = ok(
        await domain.acceptProjectInvitation({
          identity: lateInvitee,
          input: { token: staleRoomInvite.token, requestId: randomUUID() }
        })
      )
      expect(acceptedStale.conversationIds).toEqual([])
      ok(
        await domain.removeProjectMember({
          identity: maintainer,
          input: { projectId: project.id, requestId: randomUUID(), subject: lateInvitee.subject }
        })
      )
      expect(
        await domain.listProjectRoomMembers({
          identity: maintainer,
          input: { projectId: project.id, conversationId: secretRoom.id }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      expect(
        ok(
          await domain.listProjectRoomMembers({
            identity: maintainer,
            input: { projectId: project.id, conversationId: privateRoom.id }
          })
        ).members.sort()
      ).toEqual([owner.subject, maintainer.subject, member.subject].sort())
      expect(
        ok(
          await domain.revokeProjectRoomAccess({
            identity: maintainer,
            input: {
              projectId: project.id,
              conversationId: privateRoom.id,
              subject: member.subject,
              requestId: randomUUID()
            }
          })
        )
      ).toEqual({ ok: true })
      expect(
        ok(
          await domain.listProjectRoomMembers({
            identity: maintainer,
            input: { projectId: project.id, conversationId: privateRoom.id }
          })
        ).members
      ).not.toContain(member.subject)

      // Expired and revoked invitations.
      const toRevoke = ok(
        await domain.createProjectInvitation({
          identity: owner,
          input: {
            projectId: project.id,
            requestId: randomUUID(),
            target: { kind: 'token', maxUses: 2 }
          }
        })
      )
      ok(
        await domain.revokeProjectInvitation({
          identity: maintainer,
          input: {
            projectId: project.id,
            invitationId: toRevoke.invitation.id,
            requestId: randomUUID()
          }
        })
      )
      expect(
        await domain.acceptProjectInvitation({
          identity: outsider,
          input: { token: toRevoke.token, requestId: randomUUID() }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'invitation-expired' } })

      const toExpire = ok(
        await domain.createProjectInvitation({
          identity: owner,
          input: {
            projectId: project.id,
            requestId: randomUUID(),
            target: { kind: 'token', maxUses: 2 }
          }
        })
      )
      await database.pool.query(
        "UPDATE project_assistant.project_invitations SET expires_at = clock_timestamp() - interval '1 minute' WHERE id = $1",
        [toExpire.invitation.id]
      )
      expect(
        await domain.acceptProjectInvitation({
          identity: outsider,
          input: { token: toExpire.token, requestId: randomUUID() }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'invitation-expired' } })
      expect(
        ok(
          await domain.listProjectInvitations({
            identity: owner,
            input: { projectId: project.id }
          })
        ).items
      ).toEqual([])
      expect(
        ok(
          await domain.listProjectInvitations({
            identity: owner,
            input: { projectId: project.id, includeInactive: true }
          })
        ).items.length
      ).toBe(5)

      // Maintainer removes member; HTTP route check for listProjectMembers.
      expect(
        ok(
          await domain.removeProjectMember({
            identity: maintainer,
            input: { projectId: project.id, requestId: randomUUID(), subject: member.subject }
          })
        )
      ).toEqual({ projectId: project.id, subject: member.subject, revoked: true })
      const sharedLink = ok(
        await domain.createProjectInvitation({
          identity: owner,
          input: {
            projectId: project.id,
            requestId: randomUUID(),
            target: { kind: 'token', maxUses: 5 }
          }
        })
      )
      expect(
        await domain.acceptProjectInvitation({
          identity: member,
          input: { token: sharedLink.token, requestId: randomUUID() }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'forbidden' } })

      const routes = createProjectDomainRoutes({
        domain,
        authBoundary: async (c, next) => {
          c.set('identity', maintainer)
          await next()
        }
      })
      const app = new Hono().route('/', routes)
      const httpMembers = await app.request(`${API_PREFIX}/operations/listProjectMembers`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId: project.id, includeRevoked: true })
      })
      expect(httpMembers.status).toBe(200)
      const parsedMembers = OperationSchemas.listProjectMembers.output.parse(
        await httpMembers.json()
      )
      expect(parsedMembers.myRole).toBe('maintainer')
      expect(parsedMembers.members).toContainEqual({
        projectId: project.id,
        subject: member.subject,
        role: 'member',
        status: 'revoked'
      })
    })
  }
)
