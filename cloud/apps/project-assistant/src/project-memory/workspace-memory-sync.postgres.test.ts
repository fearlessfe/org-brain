import { randomUUID } from 'node:crypto'
import { IdentitySchema } from '@orca-cloud/project-assistant-contract'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTestDatabase } from '../../test-support/project-database.js'
import { createProjectDomain } from '../project-domain/project-domain.js'
import { applyMigrations } from '../postgres/apply-migrations.js'
import { migrations } from '../postgres/migrations.js'
import { createWorkspaceMemorySync } from './workspace-memory-sync.js'
import type {
  WorkspaceMemoryAccount,
  WorkspaceMemorySnapshot
} from './workspace-memory-contract.js'

const signal = () => new AbortController().signal
const identity = IdentitySchema.parse({
  kind: 'project-assistant-user',
  issuer: 'http://localhost/auth/v1',
  subject: randomUUID()
})

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'workspace memory organization',
  () => {
    let db: Awaited<ReturnType<typeof createTestDatabase>>
    let domain: ReturnType<typeof createProjectDomain>
    let snapshots: WorkspaceMemorySnapshot[]
    let account: WorkspaceMemoryAccount
    beforeEach(async () => {
      db = await createTestDatabase()
      await db.migrate()
      domain = createProjectDomain({
        pool: db.applicationPool,
        assertProjectCanArchive: async () => {}
      })
      snapshots = []
      account = {
        displayName: 'Orca account',
        status: 'active',
        checkedAt: new Date().toISOString()
      }
    })
    afterEach(async () => db?.close())

    const worker = (
      reconcile = async (snapshot: WorkspaceMemorySnapshot) => {
        snapshots.push(snapshot)
      }
    ) =>
      createWorkspaceMemorySync({
        pool: db.applicationPool,
        port: { reconcile },
        lookupAccount: async () => account,
        retryMs: 0
      })
    async function project(name = 'Same workspace name') {
      const result = await domain.createProject({
        identity,
        input: { name, requestId: randomUUID() }
      })
      if (result.kind !== 'ok') throw new Error('Project creation failed')
      return result.value
    }

    it('captures committed creation and distinct same-name workspaces with one stable user', async () => {
      const first = await project()
      const second = await project()
      const sync = worker()
      expect(await sync.runOnce(signal())).toEqual(
        expect.arrayContaining([
          { projectId: first.id, kind: 'synced' },
          { projectId: second.id, kind: 'synced' }
        ])
      )
      expect(snapshots.map((snapshot) => snapshot.projectId)).toHaveLength(2)
      expect(new Set(snapshots.map((snapshot) => snapshot.projectId)).size).toBe(2)
      for (const snapshot of snapshots) {
        expect(snapshot).toMatchObject({
          protocol: 'orca-workspace-v1',
          ownerSubject: identity.subject,
          members: [
            { subject: identity.subject, role: 'owner', status: 'active', accountStatus: 'active' }
          ]
        })
      }
      expect(await sync.runOnce(signal())).toEqual([])
      await db.pool.query('UPDATE project_assistant.projects SET name=$2 WHERE id=$1', [
        first.id,
        'Renamed'
      ])
      await sync.runOnce(signal())
      expect(snapshots.at(-1)).toMatchObject({ projectId: first.id, name: 'Renamed' })
    })

    it('captures member roles, revocation, removal and archive without filtering them away', async () => {
      const current = await project()
      const member = randomUUID()
      const sync = worker()
      await db.pool.query(
        "INSERT INTO project_assistant.project_members(project_id,subject,role,status) VALUES($1,$2,'member','revoked')",
        [current.id, member]
      )
      await sync.runOnce(signal())
      expect(snapshots.at(-1)?.members).toContainEqual(
        expect.objectContaining({ subject: member, status: 'revoked' })
      )
      await db.pool.query(
        'DELETE FROM project_assistant.project_members WHERE project_id=$1 AND subject=$2',
        [current.id, member]
      )
      await db.pool.query("UPDATE project_assistant.projects SET status='archived' WHERE id=$1", [
        current.id
      ])
      await sync.runOnce(signal())
      expect(snapshots.at(-1)).toMatchObject({
        status: 'archived',
        members: [{ subject: identity.subject }]
      })
      await db.pool.query(
        "UPDATE project_assistant.project_members SET role='member',status='revoked' WHERE project_id=$1",
        [current.id]
      )
      await sync.runOnce(signal())
      expect(snapshots.at(-1)?.members).toMatchObject([{ role: 'member', status: 'revoked' }])
    })

    it('persists sanitized failure and recovers with a new worker and a higher fence', async () => {
      const current = await project()
      let attemptedRevision = 0
      const failing = worker(async (snapshot) => {
        attemptedRevision = snapshot.revision
        throw new Error('credential-must-never-persist')
      })
      expect(await failing.runOnce(signal())).toEqual([
        { projectId: current.id, kind: 'unavailable' }
      ])
      const failed = await failing.status(current.id)
      expect(failed).toMatchObject({
        attempts: 1,
        failureReason: 'unavailable',
        acknowledgedRevision: 0
      })
      expect(JSON.stringify(failed)).not.toContain('credential')
      const recovered = worker()
      expect(await recovered.runOnce(signal())).toEqual([{ projectId: current.id, kind: 'synced' }])
      expect(snapshots[0]?.revision).toBeGreaterThan(attemptedRevision)
      const status = await recovered.status(current.id)
      expect(status?.acknowledgedRevision).toBe(status?.revision)
      expect(status).toMatchObject({ attempts: 0, failureReason: null })
    })

    it('bounds polling and persists account-directory backoff without exposing errors', async () => {
      const first = await project()
      const second = await project()
      const sync = createWorkspaceMemorySync({
        pool: db.applicationPool,
        port: {
          reconcile: async (snapshot) => {
            snapshots.push(snapshot)
          }
        },
        lookupAccount: async () => {
          throw new Error('private-directory-error')
        },
        projectLimit: 1,
        retryMs: 60_000
      })
      expect(await sync.runOnce(signal())).toHaveLength(1)
      expect(await sync.runOnce(signal())).toHaveLength(1)
      expect(await sync.runOnce(signal())).toEqual([])
      expect(snapshots).toEqual([])
      for (const id of [first.id, second.id]) {
        const status = await sync.status(id)
        expect(status).toMatchObject({ failureReason: 'unavailable', attempts: 1 })
        expect(JSON.stringify(status)).not.toContain('private-directory')
      }
    })

    it('serializes concurrent workers without holding a transaction over remote I/O', async () => {
      const current = await project()
      const started = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const slow = worker(async (snapshot) => {
        snapshots.push(snapshot)
        started.resolve()
        await release.promise
      })
      const running = slow.runOnce(signal())
      await started.promise
      try {
        expect(await worker().runOnce(signal())).toEqual([])
        await db.pool.query(
          "UPDATE project_assistant.project_members SET status='revoked' WHERE project_id=$1",
          [current.id]
        )
      } finally {
        release.resolve()
      }
      expect(await running).toEqual([{ projectId: current.id, kind: 'superseded' }])
      const next = worker()
      expect(await next.runOnce(signal())).toEqual([{ projectId: current.id, kind: 'synced' }])
      expect(snapshots.at(-1)?.members[0]?.status).toBe('revoked')
      expect(snapshots.at(-1)?.revision).toBeGreaterThan(snapshots[0]?.revision ?? 0)
    })

    it('refreshes trusted account status independently of login/logout and membership', async () => {
      const current = await project()
      const sync = worker()
      await sync.runOnce(signal())
      account = {
        displayName: 'Disabled user',
        status: 'inactive',
        checkedAt: new Date().toISOString()
      }
      await db.pool.query(
        "UPDATE project_assistant.workspace_memory_sync SET next_attempt_at='-infinity' WHERE project_id=$1",
        [current.id]
      )
      await sync.runOnce(signal())
      expect(snapshots.at(-1)?.members[0]).toMatchObject({
        subject: identity.subject,
        status: 'active',
        accountStatus: 'inactive',
        displayName: 'Disabled user'
      })
      expect(snapshots.at(-1)?.revision).toBeGreaterThan(snapshots[0]?.revision ?? 0)
      expect(
        (
          await db.pool.query(
            'SELECT status FROM project_assistant.project_members WHERE project_id=$1',
            [current.id]
          )
        ).rows
      ).toEqual([{ status: 'active' }])
    })

    it('backfills existing workspaces once and preserves their IDs across repeated migration', async () => {
      const previous = await createTestDatabase()
      try {
        await applyMigrations(
          previous.pool,
          migrations.filter((migration) => migration.version < 12)
        )
        await previous.grantRuntime()
        const old = createProjectDomain({
          pool: previous.applicationPool,
          assertProjectCanArchive: async () => {}
        })
        const result = await old.createProject({
          identity,
          input: { name: 'Existing', requestId: randomUUID() }
        })
        if (result.kind !== 'ok') throw new Error('Previous project creation failed')
        await previous.migrate()
        await previous.migrate()
        const sync = createWorkspaceMemorySync({
          pool: previous.applicationPool,
          port: {
            reconcile: async (snapshot) => {
              snapshots.push(snapshot)
            }
          },
          lookupAccount: async () => account
        })
        expect(await sync.runOnce(signal())).toEqual([
          { projectId: result.value.id, kind: 'synced' }
        ])
        expect(snapshots).toHaveLength(1)
        expect(snapshots[0]).toMatchObject({ projectId: result.value.id, name: 'Existing' })
        expect(await sync.runOnce(signal())).toEqual([])
      } finally {
        await previous.close()
      }
    })

    it('rolls back queue changes with business transactions and ignores irrelevant project writes', async () => {
      const current = await project()
      const sync = worker()
      await sync.runOnce(signal())
      const before = await sync.status(current.id)
      const client = await db.pool.connect()
      try {
        await client.query('BEGIN')
        await client.query('UPDATE project_assistant.projects SET name=$2 WHERE id=$1', [
          current.id,
          'Rolled back'
        ])
        await client.query('ROLLBACK')
      } finally {
        client.release()
      }
      await db.pool.query('UPDATE project_assistant.projects SET revision=revision+1 WHERE id=$1', [
        current.id
      ])
      expect(await sync.status(current.id)).toEqual(before)
      expect(await sync.runOnce(AbortSignal.abort())).toEqual([])
      await sync.run(AbortSignal.abort())
    })
  }
)
