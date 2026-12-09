import { randomBytes, randomUUID } from 'node:crypto'
import {
  IdentitySchema,
  ProjectIdSchema,
  SubjectSchema,
  type Identity
} from '@orca-cloud/project-assistant-contract'
import type { Pool, PoolClient, QueryResult } from 'pg'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { submitTurn, attemptCommand } from '../generation/turn-commands.js'
import { hostDigest } from './execution-access.js'
import { createExecutionHostProtocol } from './execution-host-protocol.js'
import { acknowledgeRevokedRunStop, collectHostRevokedRuns } from './execution-revocation.js'
import { grantRoomMember } from './plan-roles.js'
import { createProjectDomain } from './project-domain.js'
import { createProjectExecution } from './project-execution.js'
import { acceptProjectInvitation, invitationDigest } from './project-invitations.js'
import { revokeProjectRoomAccess } from './project-members.js'
import { createRoomCliContext } from './room-cli-context.js'

type QueryHandler = (sql: string, params: readonly unknown[]) => unknown[] | undefined

function createMockDb(handler: QueryHandler) {
  const queries: Array<{ sql: string; params: readonly unknown[] }> = []
  const client = {
    query: vi.fn(async (sql: string, params: readonly unknown[] = []) => {
      const text = sql.replace(/\s+/g, ' ').trim()
      queries.push({ sql: text, params })
      if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') {
        return { rows: [], rowCount: 0 } as unknown as QueryResult
      }
      const rows = handler(text, params) ?? []
      return { rows, rowCount: rows.length } as unknown as QueryResult
    }),
    release: vi.fn()
  } as unknown as PoolClient
  const pool = {
    connect: vi.fn(async () => client),
    query: client.query
  } as unknown as Pool
  return { pool, client, queries }
}

function makeIdentity(subject = randomUUID()): Identity {
  return IdentitySchema.parse({
    kind: 'project-assistant-user',
    issuer: 'http://localhost/auth/v1',
    subject
  })
}

function makeProjectRow(projectId: string, ownerSubject: string, memberRole = 'maintainer') {
  return {
    id: projectId,
    owner: ownerSubject,
    name: 'Workspace',
    description: '',
    status: 'active',
    revision: 1,
    contextVersion: 0,
    updatedAt: '2026-12-09T00:00:00.000000Z',
    position: 1,
    checkout: null,
    memberRole
  }
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('multi-member execution revocation, invitation bounds, and rollback kill switch', () => {
  it('never treats absence from activeRunIds as confirmed local stop and converges timed-out runs without stopConfirmed', async () => {
    const hostId = randomUUID()
    const unackedRunId = randomUUID()
    const timedOutRunId = randomUUID()
    const { client, queries } = createMockDb((sql) => {
      if (sql.includes('UPDATE project_assistant.execution_runs SET phase =')) {
        return [{ id: timedOutRunId }]
      }
      if (sql.includes('UPDATE project_assistant.room_cli_stages SET phase =')) {
        return []
      }
      if (
        sql.includes(
          'UPDATE project_assistant.execution_runs SET revocation_delivered_at = COALESCE'
        )
      ) {
        return [{ id: unackedRunId, revocation_reason: 'room-access-revoked' }]
      }
      return []
    })

    const result = await collectHostRevokedRuns(client, hostId, [])
    expect(result).toEqual({
      convergedRunCount: 1,
      revokedRuns: [{ runId: unackedRunId, code: 'room-access-revoked' }]
    })
    // Must never auto-stamp revocation_stopped_at on poll when activeRunIds omits a run.
    expect(queries.some((q) => q.sql.includes('SET revocation_stopped_at'))).toBe(false)
    // Timeout convergence updates phase to terminal while keeping revocation_stopped_at NULL.
    expect(
      queries.some(
        (q) =>
          q.sql.includes("SET phase = 'failed'") &&
          q.sql.includes("revoked_at <= clock_timestamp() - interval '30 seconds'") &&
          !q.sql.includes('SET revocation_stopped_at')
      )
    ).toBe(true)

    const ackDb = createMockDb((sql) =>
      sql.includes('UPDATE project_assistant.execution_runs SET revocation_stopped_at')
        ? [{ id: unackedRunId }]
        : []
    )
    expect(
      await acknowledgeRevokedRunStop(ackDb.client, hostId, unackedRunId, 'Stopped locally')
    ).toBe('execution-run')
  })

  it('accepts stop-ack fail for already-revoked runs even after host, member, or project revocation while rejecting other calls', async () => {
    const token = randomBytes(32).toString('hex')
    const hostId = randomUUID()
    const projectId = ProjectIdSchema.parse(randomUUID())
    const subject = SubjectSchema.parse(randomUUID())
    const workerId = randomUUID()
    const revokedRunId = randomUUID()
    const activeRunId = randomUUID()

    let stoppedIds: string[] = []
    const { pool } = createMockDb((sql, params) => {
      if (sql.includes('FROM project_assistant.execution_hosts WHERE digest = $1')) {
        return [
          {
            id: hostId,
            project_id: projectId,
            subject,
            revoked: true,
            live: true
          }
        ]
      }
      if (sql.includes('FROM project_assistant.projects p LEFT JOIN')) {
        return [{ status: 'archived', member_status: 'revoked' }]
      }
      if (sql.includes('UPDATE project_assistant.execution_runs SET revocation_stopped_at')) {
        if (params[0] === revokedRunId && params[1] === hostId) {
          stoppedIds.push(revokedRunId)
          return [{ id: revokedRunId }]
        }
        return []
      }
      if (sql.includes('SELECT id FROM project_assistant.projects WHERE id = $1 FOR UPDATE')) {
        return [{ id: projectId }]
      }
      if (sql.includes('INSERT INTO project_assistant.project_changes')) {
        return [{ sequence: '1' }]
      }
      return []
    })

    const protocol = createExecutionHostProtocol({ pool, issuer: 'http://localhost/auth/v1' })

    expect(await protocol(token, { kind: 'poll', workerId })).toMatchObject({
      kind: 'error',
      error: { code: 'forbidden' }
    })
    expect(
      await protocol(token, {
        kind: 'fail',
        workerId,
        runId: activeRunId,
        evidence: 'Not a revoked run'
      })
    ).toMatchObject({
      kind: 'error',
      error: { code: 'forbidden' }
    })
    expect(
      await protocol(token, {
        kind: 'fail',
        workerId,
        runId: revokedRunId,
        evidence: 'Stopped locally after revocation'
      })
    ).toEqual({
      kind: 'ok',
      value: { ack: true }
    })
    expect(stoppedIds).toEqual([revokedRunId])
  })

  it('maps cancelled retired room_cli_stages matched by revoked_digest to 409 run-revoked', async () => {
    const contextToken = randomBytes(32).toString('hex')
    const digest = hostDigest(contextToken)
    const { pool } = createMockDb((sql, params) => {
      if (sql.includes('FROM project_assistant.room_cli_stages r') && params[0] === digest) {
        expect(sql).toContain("r.phase IN ('revoked', 'retired')")
        return [
          {
            id: randomUUID(),
            snapshot_id: randomUUID(),
            subject: randomUUID(),
            phase: 'retired',
            revocation_reason: 'run-cancelled',
            revoked: true,
            matched_revoked: true,
            attempt_current: false,
            turn_active: false,
            lease_live: false,
            host_live: true,
            host_revoked: false,
            host_authorized: true,
            project_archived: false,
            member_active: true,
            room_visible: true
          }
        ]
      }
      return []
    })

    const roomCli = createRoomCliContext(pool, 'http://localhost/auth/v1')
    expect(await roomCli.authorize(contextToken)).toMatchObject({
      kind: 'error',
      error: { code: 'run-revoked' }
    })
    expect(await roomCli.call(contextToken, { name: 'get_task_context' })).toMatchObject({
      kind: 'error',
      error: { code: 'run-revoked' }
    })
  })

  it('prevents maintainers from bypassing invitations or resurrecting evicted members via grantRoomMember while preserving owner compatibility', async () => {
    const projectId = randomUUID()
    const roomId = randomUUID()
    const target = SubjectSchema.parse(randomUUID())

    // Maintainer cannot add uninvited outsider.
    const outsiderDb = createMockDb(() => [])
    await expect(
      grantRoomMember(outsiderDb.client, projectId, roomId, target, 'maintainer')
    ).rejects.toMatchObject({ detail: { code: 'forbidden' } })

    // Maintainer cannot resurrect revoked member.
    const revokedDb = createMockDb((sql) =>
      sql.includes('SELECT status FROM project_assistant.project_members')
        ? [{ status: 'revoked' }]
        : []
    )
    await expect(
      grantRoomMember(revokedDb.client, projectId, roomId, target, 'maintainer')
    ).rejects.toMatchObject({ detail: { code: 'forbidden' } })

    // Maintainer CAN grant room access to an already-active member.
    const activeDb = createMockDb((sql) =>
      sql.includes('SELECT status FROM project_assistant.project_members')
        ? [{ status: 'active' }]
        : []
    )
    await expect(
      grantRoomMember(activeDb.client, projectId, roomId, target, 'maintainer')
    ).resolves.toBeUndefined()
    expect(
      activeDb.queries.some((q) => q.sql.includes('INSERT INTO project_assistant.project_members'))
    ).toBe(false)

    // Owner retains direct insert / re-admit behavior.
    const ownerDb = createMockDb(() => [])
    await expect(
      grantRoomMember(ownerDb.client, projectId, roomId, target, 'owner')
    ).resolves.toBeUndefined()
    expect(
      ownerDb.queries.some((q) => q.sql.includes('INSERT INTO project_assistant.project_members'))
    ).toBe(true)
  })

  it('blocks maintainers from revoking room access of an owner or another maintainer', async () => {
    const owner = makeIdentity()
    const maintainer = makeIdentity()
    const peerMaintainer = SubjectSchema.parse(randomUUID())
    const projectId = ProjectIdSchema.parse(randomUUID())
    const roomId = randomUUID()

    const { client } = createMockDb((sql, params) => {
      if (sql.includes('FROM project_assistant.conversations c')) {
        return [{ projectId, workspaceAgent: false }]
      }
      if (sql.includes('FROM project_assistant.projects p JOIN project_assistant.project_members')) {
        return [makeProjectRow(projectId, owner.subject, 'maintainer')]
      }
      if (sql.includes('SELECT id FROM project_assistant.visible_room_members')) {
        return [{ id: randomUUID() }]
      }
      if (sql.includes('FROM project_assistant.operation_receipts')) {
        return []
      }
      if (sql.includes('SELECT role FROM project_assistant.project_members')) {
        return [{ role: params[1] === peerMaintainer ? 'maintainer' : 'owner' }]
      }
      return []
    })

    await expect(
      revokeProjectRoomAccess(client, maintainer, {
        projectId,
        conversationId: roomId,
        subject: peerMaintainer,
        requestId: randomUUID()
      })
    ).rejects.toMatchObject({ detail: { code: 'forbidden' } })
  })

  it('re-verifies live inviter role and visible room access during acceptProjectInvitation', async () => {
    const token = randomBytes(24).toString('hex')
    const tokenHash = invitationDigest(token)
    const projectId = ProjectIdSchema.parse(randomUUID())
    const ownerSubject = randomUUID()
    const inviterSubject = randomUUID()
    const authorizedRoom = randomUUID()
    const revokedRoom = randomUUID()
    const invitee = makeIdentity()

    let inviterRole = 'maintainer'
    let inviterStatus = 'active'

    const makePool = () =>
      createMockDb((sql, params) => {
        if (sql.includes('FROM project_assistant.operation_receipts')) return []
        if (sql.includes('SELECT i.kind, i.target_email AS email')) {
          expect(params[0]).toBe(tokenHash)
          return [
            {
              kind: 'token',
              email: null,
              expired: false,
              revoked: false,
              exhausted: false,
              projectStatus: 'active'
            }
          ]
        }
        if (sql.includes('FOR UPDATE OF i, p')) {
          return [
            {
              id: randomUUID(),
              projectId,
              invitedBy: inviterSubject,
              kind: 'token',
              email: null,
              role: 'member',
              conversationIds: [authorizedRoom, revokedRoom],
              maxUses: 5,
              usedCount: 0,
              expired: false,
              revoked: false,
              projectStatus: 'active'
            }
          ]
        }
        if (
          sql.includes('SELECT role, status FROM project_assistant.project_members') &&
          params[1] === invitee.subject
        ) {
          return []
        }
        if (
          sql.includes('SELECT role, status FROM project_assistant.project_members') &&
          params[1] === inviterSubject
        ) {
          return [{ role: inviterRole, status: inviterStatus }]
        }
        if (sql.includes('JOIN project_assistant.visible_room_members m')) {
          expect(params[2]).toBe(inviterSubject)
          return [{ id: authorizedRoom }]
        }
        if (sql.includes('FROM project_assistant.projects p JOIN project_assistant.project_members')) {
          return [makeProjectRow(projectId, ownerSubject, 'member')]
        }
        return []
      }).pool

    const partialGrant = await acceptProjectInvitation({
      pool: makePool(),
      identity: invitee,
      input: { token, requestId: randomUUID() }
    })
    expect(partialGrant.conversationIds).toEqual([authorizedRoom])

    // If inviter was demoted to member before acceptance, no private rooms are granted.
    inviterRole = 'member'
    const demotedGrant = await acceptProjectInvitation({
      pool: makePool(),
      identity: makeIdentity(),
      input: { token, requestId: randomUUID() }
    })
    expect(demotedGrant.conversationIds).toEqual([])
  })

  it('enforces PROJECT_ASSISTANT_MULTI_MEMBER_EXECUTION_ENABLED rollback kill switch', async () => {
    vi.stubEnv('PROJECT_ASSISTANT_MULTI_MEMBER_EXECUTION_ENABLED', 'false')
    const owner = makeIdentity()
    const member = makeIdentity()
    const projectId = ProjectIdSchema.parse(randomUUID())
    const roomId = randomUUID()
    const planId = randomUUID()
    const turnId = randomUUID()
    const attemptId = randomUUID()

    const { pool, client } = createMockDb((sql, params) => {
      if (sql.includes('FROM project_assistant.operation_receipts')) return []
      if (sql.includes('FROM project_assistant.conversations c')) {
        return [{ projectId, workspaceAgent: false }]
      }
      if (sql.includes('FROM project_assistant.projects p JOIN project_assistant.project_members')) {
        const caller = params[1] === owner.subject ? 'owner' : 'maintainer'
        return [makeProjectRow(projectId, owner.subject, caller)]
      }
      if (sql.includes('project_assistant.visible_room_members')) {
        return [{ id: randomUUID(), conversation_id: roomId }]
      }
      if (sql.includes('FROM project_assistant.plans WHERE')) {
        return [
          {
            id: planId,
            projectId,
            title: 'Plan',
            currentVersion: 1,
            contextVersion: 0
          }
        ]
      }
      if (sql.includes('FROM project_assistant.plan_work WHERE plan_id=$1')) {
        return [{ version: 1 }]
      }
      if (sql.includes('FROM project_assistant.plan_roles WHERE plan_id=$1')) {
        return [{ executor: member.subject, reviewer: owner.subject }]
      }
      if (sql.includes('SELECT conversation_id AS "conversationId" FROM project_assistant.turns')) {
        return [{ conversationId: roomId }]
      }
      if (sql.includes('FROM project_assistant.turns t JOIN project_assistant.generation_attempts')) {
        return [
          {
            turn: {
              id: turnId,
              conversationId: roomId,
              messageId: randomUUID(),
              requestedBy: member.subject,
              requestId: randomUUID(),
              inputFingerprint: 'a'.repeat(64),
              mode: { kind: 'chat' },
              attempt: {
                id: attemptId,
                turnId,
                number: 1,
                state: { kind: 'queued' },
                usage: null
              }
            },
            projectId,
            piChat: false,
            roomCli: {
              version: 2,
              stages: [{ agent: 'codex', instruction: 'inspect' }]
            },
            snapshotId: null,
            workerId: null,
            generation: 0,
            leaseExpiresAt: null,
            leaseLive: false,
            checkpoint: 0,
            text: '',
            contextVersion: null
          }
        ]
      }
      return []
    })

    const domain = createProjectDomain({
      pool,
      assertProjectCanArchive: async () => {}
    })
    expect(
      await domain.createProjectInvitation({
        identity: owner,
        input: {
          projectId,
          requestId: randomUUID(),
          target: { kind: 'token', maxUses: 1 }
        }
      })
    ).toMatchObject({ kind: 'error', error: { code: 'unsupported-capability' } })
    expect(
      await domain.acceptProjectInvitation({
        identity: member,
        input: { token: 'a'.repeat(32), requestId: randomUUID() }
      })
    ).toMatchObject({ kind: 'error', error: { code: 'unsupported-capability' } })
    expect(
      await domain.updateProjectMemberRole({
        identity: owner,
        input: {
          projectId,
          requestId: randomUUID(),
          subject: member.subject,
          role: 'maintainer'
        }
      })
    ).toMatchObject({ kind: 'error', error: { code: 'unsupported-capability' } })

    const execution = createProjectExecution({ pool, issuer: owner.issuer })
    expect(
      await execution.pairExecutionHost({
        identity: member,
        input: { projectId, label: 'Member Host' }
      })
    ).toMatchObject({ kind: 'error', error: { code: 'forbidden' } })
    expect(
      await execution.dispatchPlanExecution({
        identity: member,
        input: {
          planId,
          expectedRevision: 1,
          hostId: randomUUID(),
          agent: 'codex',
          requestId: randomUUID()
        }
      })
    ).toMatchObject({ kind: 'error', error: { code: 'forbidden' } })

    await expect(
      submitTurn(
        client,
        member,
        {
          conversationId: roomId,
          requestId: randomUUID(),
          mode: { kind: 'chat' },
          text: '@codex inspect',
          roomCli: {
            version: 2,
            stages: [{ agent: 'codex', instruction: 'inspect' }]
          }
        },
        {}
      )
    ).rejects.toMatchObject({ detail: { code: 'forbidden' } })

    await expect(
      attemptCommand(
        client,
        member,
        'cancelTurn',
        {
          turnId,
          expectedAttemptId: attemptId,
          requestId: randomUUID()
        },
        {}
      )
    ).rejects.toMatchObject({ detail: { code: 'forbidden' } })
  })
})
