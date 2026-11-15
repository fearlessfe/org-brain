import { randomUUID } from 'node:crypto'
import {
  MemoryRecordSchema,
  MemoryFailureSchema,
  ProjectIdSchema,
  RequestIdSchema,
  SubjectSchema,
  VersionSchema,
  type Identity,
  type ProjectId,
  type Subject
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { getContextVersion } from '../project-context/context-versions.js'
import { fail } from '../project-domain/domain-error.js'
import { requireProject } from '../project-domain/project-access.js'
import { hasUnindexedDiscussion } from './discussion-sources.js'

export { MemoryFailureSchema } from '@orca-cloud/project-assistant-contract'
export type MemoryFailure = z.infer<typeof MemoryFailureSchema>
export const MemoryBindingSchema = z.object({
  id: RequestIdSchema,
  projectId: ProjectIdSchema,
  subject: SubjectSchema,
  contextVersion: z.coerce.number().pipe(VersionSchema),
  record: MemoryRecordSchema,
  state: z.enum(['pending', 'synced', 'unverifiable', 'retired']),
  remoteIds: z.array(z.string().min(1).max(512)).max(1000),
  failureReason: MemoryFailureSchema.nullable(),
  attempts: z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
})
export type MemoryBinding = z.infer<typeof MemoryBindingSchema>
export const bindingColumns = `id, project_id AS "projectId", subject,
  context_version AS "contextVersion", record, state, remote_ids AS "remoteIds",
  failure_reason AS "failureReason", attempts`
export type MemoryTransaction = { client: PoolClient; identity: Identity; projectId: ProjectId }

export async function readMemorySourceSubject(input: MemoryTransaction) {
  const project = await requireProject(input)
  const result = await input.client.query<Record<string, unknown>>(
    `SELECT subject FROM project_assistant.context_sync_outbox
     WHERE project_id=$1 AND context_version=$2`,
    [input.projectId, project.contextVersion]
  )
  return result.rows.length === 0
    ? project.owner
    : z.object({ subject: SubjectSchema }).parse(result.rows[0]).subject
}

export async function prepareMemorySources(input: MemoryTransaction) {
  const context = await getContextVersion(input)
  if (context.version === 0) return context
  const event = await input.client.query<Record<string, unknown>>(
    `SELECT id, subject FROM project_assistant.context_sync_outbox
     WHERE project_id=$1 AND context_version=$2`,
    [input.projectId, context.version]
  )
  const parsed = z.object({ id: RequestIdSchema, subject: SubjectSchema }).safeParse(event.rows[0])
  if (!parsed.success || parsed.data.subject !== input.identity.subject) fail('not-found')
  const outboxId = parsed.data.id
  const prepared = await input.client.query(
    `INSERT INTO project_assistant.memory_sync_versions
     (outbox_id,project_id,subject,context_version,entry_count) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (outbox_id) DO NOTHING RETURNING outbox_id`,
    [outboxId, input.projectId, input.identity.subject, context.version, context.entries.length]
  )
  if (prepared.rowCount === 1) {
    await input.client.query(
      `UPDATE project_assistant.memory_bindings SET next_attempt_at=clock_timestamp()
       WHERE project_id=$1 AND subject=$2 AND context_version<$3 AND state<>'retired'`,
      [input.projectId, input.identity.subject, context.version]
    )
  }
  const rows = context.entries.map((entry) => {
    const id = randomUUID()
    return {
      id,
      entry_id: entry.id,
      record: MemoryRecordSchema.parse({
        recordId: id,
        text: entry.text,
        sources: [
          {
            subject: input.identity.subject,
            projectId: input.projectId,
            entryId: entry.id,
            contextVersion: context.version,
            source: entry.source
          }
        ]
      })
    }
  })
  await input.client.query(
    `INSERT INTO project_assistant.memory_bindings
     (id,outbox_id,project_id,subject,context_version,entry_id,record)
     SELECT r.id,$1,$2,$3,$4,r.entry_id,r.record
     FROM jsonb_to_recordset($5::jsonb) AS r(id uuid,entry_id uuid,record jsonb)
     ON CONFLICT (project_id,subject,context_version,entry_id) DO NOTHING`,
    [outboxId, input.projectId, input.identity.subject, context.version, JSON.stringify(rows)]
  )
  return context
}

export async function readMemoryStatus(input: MemoryTransaction & { sourceSubject?: Subject }) {
  const context = await getContextVersion(input)
  const subject = input.sourceSubject ?? (await readMemorySourceSubject(input))
  const result = await input.client.query<Record<string, unknown>>(
    `SELECT ${bindingColumns} FROM project_assistant.memory_bindings
     WHERE project_id=$1 AND subject=$2 AND context_version=$3 AND state<>'retired'`,
    [input.projectId, subject, context.version]
  )
  const bindings = result.rows.map((row) => MemoryBindingSchema.parse(row))
  const obsolete = await input.client.query<Record<string, unknown>>(
    `SELECT count(*) AS pending,max(failure_reason) AS reason FROM project_assistant.memory_bindings
     WHERE project_id=$1 AND subject=$2 AND context_version<>$3 AND state<>'retired'`,
    [input.projectId, subject, context.version]
  )
  const pending = z
    .object({
      pending: z.coerce.number().int().nonnegative(),
      reason: MemoryFailureSchema.nullable()
    })
    .parse(obsolete.rows[0])
  const cleanup =
    pending.pending === 0
      ? { kind: 'clear-at-last-check' as const }
      : pending.reason
        ? { kind: 'degraded' as const, reason: pending.reason }
        : { kind: 'pending' as const }
  const failure = bindings.find((binding) => binding.failureReason !== null)?.failureReason
  if (failure)
    return { kind: 'degraded' as const, contextVersion: context.version, reason: failure, cleanup }
  if (
    bindings.filter((binding) => binding.record.sources.every((source) => !('kind' in source)))
      .length !== context.entries.length ||
    bindings.some((binding) => binding.state !== 'synced') ||
    (await hasUnindexedDiscussion({ ...input, sourceSubject: subject, version: context.version }))
  )
    return { kind: 'pending' as const, contextVersion: context.version, cleanup }
  return { kind: 'synced' as const, contextVersion: context.version, cleanup }
}
