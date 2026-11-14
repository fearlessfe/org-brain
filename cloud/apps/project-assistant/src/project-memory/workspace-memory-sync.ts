import { setTimeout as delay } from 'node:timers/promises'
import { ProjectIdSchema, SubjectSchema } from '@orca-cloud/project-assistant-contract'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import {
  WorkspaceMemoryAccountSchema,
  WorkspaceMemorySnapshotSchema,
  type WorkspaceMemoryAccount,
  type WorkspaceMemoryPort
} from './workspace-memory-contract.js'

const RevisionSchema = z.coerce.number().int().nonnegative().safe()
const StatusSchema = z.object({
  projectId: ProjectIdSchema,
  revision: RevisionSchema,
  acknowledgedRevision: RevisionSchema,
  attempts: RevisionSchema,
  failureReason: z.enum(['unavailable', 'invalid-state']).nullable(),
  checkedAt: z.date().nullable(),
  nextAttemptAt: z.union([z.date(), z.number()])
})
const MemberSchema = z.object({
  subject: SubjectSchema,
  role: z.enum(['owner', 'member']),
  status: z.enum(['active', 'revoked'])
})
const SnapshotRowSchema = WorkspaceMemorySnapshotSchema.omit({ members: true, protocol: true })
const columns = `project_id AS "projectId", revision,
  acknowledged_revision AS "acknowledgedRevision", attempts, failure_reason AS "failureReason",
  checked_at AS "checkedAt", next_attempt_at AS "nextAttemptAt"`
type Report = {
  projectId: string
  kind: 'synced' | 'superseded' | 'unavailable' | 'invalid-state' | 'cancelled'
}

export function createWorkspaceMemorySync(options: {
  pool: Pool
  port: WorkspaceMemoryPort
  lookupAccount(subject: string, signal: AbortSignal): Promise<WorkspaceMemoryAccount>
  pollMs?: number
  refreshMs?: number
  retryMs?: number
  projectLimit?: number
}) {
  const pollMs = z
    .number()
    .int()
    .min(100)
    .max(30_000)
    .parse(options.pollMs ?? 1000)
  const refreshMs = z
    .number()
    .int()
    .min(100)
    .max(300_000)
    .parse(options.refreshMs ?? 30_000)
  const retryMs = z
    .number()
    .int()
    .min(0)
    .max(300_000)
    .parse(options.retryMs ?? 5000)
  const projectLimit = z
    .number()
    .int()
    .min(1)
    .max(100)
    .parse(options.projectLimit ?? 10)

  async function readSnapshot(client: PoolClient, projectId: string) {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ')
    try {
      // Every attempt gets a fresh fence: account facts can change while retrying a revision.
      await client.query(
        `UPDATE project_assistant.workspace_memory_sync SET revision=revision+1
         WHERE project_id=$1 AND next_attempt_at<=clock_timestamp()`,
        [projectId]
      )
      const project = await client.query<Record<string, unknown>>(
        `SELECT p.id AS "projectId",p.name,p.description,p.status,
           p.owner_subject AS "ownerSubject",s.revision
         FROM project_assistant.projects p
         JOIN project_assistant.workspace_memory_sync s ON s.project_id=p.id
         WHERE p.id=$1 AND s.next_attempt_at<=clock_timestamp()`,
        [projectId]
      )
      const members = await client.query<Record<string, unknown>>(
        `SELECT subject,role,status FROM project_assistant.project_members
         WHERE project_id=$1 ORDER BY subject`,
        [projectId]
      )
      await client.query('COMMIT')
      if (!project.rows[0]) return null
      return {
        revision: z.object({ revision: RevisionSchema }).parse(project.rows[0]).revision,
        project: SnapshotRowSchema.safeParse(project.rows[0]),
        members: z.array(MemberSchema).safeParse(members.rows)
      }
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    }
  }

  async function retry(client: PoolClient, projectId: string, revision: number, reason: string) {
    await client.query(
      `UPDATE project_assistant.workspace_memory_sync
       SET attempts=attempts+1,failure_reason=$3,checked_at=clock_timestamp(),
         next_attempt_at=clock_timestamp()+$4*interval '1 millisecond'
       WHERE project_id=$1 AND revision=$2`,
      [projectId, revision, reason, retryMs]
    )
  }

  async function reconcile(
    client: PoolClient,
    projectId: string,
    signal: AbortSignal
  ): Promise<Report> {
    const source = await readSnapshot(client, projectId)
    if (!source) return { projectId, kind: 'superseded' }
    if (!source.project.success || !source.members.success) {
      await retry(client, projectId, source.revision, 'invalid-state')
      return { projectId, kind: 'invalid-state' }
    }
    const project = source.project.data
    const members = []
    for (const member of source.members.data) {
      if (signal.aborted) return { projectId, kind: 'cancelled' }
      let raw: unknown
      try {
        raw = await options.lookupAccount(member.subject, signal)
      } catch {
        await retry(client, projectId, project.revision, 'unavailable')
        return { projectId, kind: signal.aborted ? 'cancelled' : 'unavailable' }
      }
      const account = WorkspaceMemoryAccountSchema.safeParse(raw)
      if (!account.success) {
        await retry(client, projectId, project.revision, 'invalid-state')
        return { projectId, kind: 'invalid-state' }
      }
      members.push({
        ...member,
        displayName: account.data.displayName,
        accountStatus: account.data.status,
        accountCheckedAt: account.data.checkedAt
      })
    }
    if (signal.aborted) return { projectId, kind: 'cancelled' }
    const snapshot = WorkspaceMemorySnapshotSchema.parse({
      protocol: 'orca-workspace-v1',
      ...project,
      members
    })
    try {
      await options.port.reconcile(snapshot, signal)
    } catch {
      await retry(client, projectId, project.revision, 'unavailable')
      return { projectId, kind: signal.aborted ? 'cancelled' : 'unavailable' }
    }
    const acknowledged = await client.query(
      `UPDATE project_assistant.workspace_memory_sync
       SET acknowledged_revision=$2,attempts=0,failure_reason=NULL,checked_at=clock_timestamp(),
         next_attempt_at=clock_timestamp()+$3*interval '1 millisecond'
       WHERE project_id=$1 AND revision=$2`,
      [projectId, project.revision, refreshMs]
    )
    return { projectId, kind: acknowledged.rowCount === 1 ? 'synced' : 'superseded' }
  }

  async function runOnce(signal: AbortSignal): Promise<Report[]> {
    if (signal.aborted) return []
    const candidates = await options.pool.query<Record<string, unknown>>(
      `SELECT project_id FROM project_assistant.workspace_memory_sync
       WHERE next_attempt_at<=clock_timestamp() ORDER BY next_attempt_at,project_id LIMIT $1`,
      [projectLimit]
    )
    const rows = z.array(z.object({ project_id: ProjectIdSchema })).parse(candidates.rows)
    const reports: Report[] = []
    for (const { project_id: projectId } of rows) {
      if (signal.aborted) break
      const client = await options.pool.connect()
      const key = `project-assistant:workspace-memory:${projectId}`
      let locked = false
      let discard = false
      try {
        const result = await client.query<Record<string, unknown>>(
          'SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked',
          [key]
        )
        locked = z.object({ locked: z.boolean() }).parse(result.rows[0]).locked
        if (locked) reports.push(await reconcile(client, projectId, signal))
      } finally {
        if (locked) {
          await client
            .query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [key])
            .catch(() => {
              discard = true
            })
        }
        client.release(discard)
      }
    }
    return reports
  }

  return {
    runOnce,
    async status(projectId: string) {
      const result = await options.pool.query<Record<string, unknown>>(
        `SELECT ${columns} FROM project_assistant.workspace_memory_sync WHERE project_id=$1`,
        [ProjectIdSchema.parse(projectId)]
      )
      return result.rows[0] ? StatusSchema.parse(result.rows[0]) : null
    },
    async run(signal: AbortSignal) {
      while (!signal.aborted) {
        await runOnce(signal)
        try {
          await delay(pollMs, undefined, { signal })
        } catch {
          if (!signal.aborted) throw new Error('Workspace memory synchronization interrupted')
        }
      }
    }
  }
}
