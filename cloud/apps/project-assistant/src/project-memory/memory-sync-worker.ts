import { setTimeout as delay } from 'node:timers/promises'
import {
  IdentitySchema,
  ProjectIdSchema,
  SubjectSchema
} from '@orca-cloud/project-assistant-contract'
import type { Pool } from 'pg'
import { z } from 'zod'
import { domainResult } from '../project-domain/domain-error.js'
import type { createMemorySync } from './memory-sync.js'

export function createMemorySyncWorker(options: {
  pool: Pool
  sync: ReturnType<typeof createMemorySync>
  issuer: string
  pollMs?: number
  projectLimit?: number
}) {
  const issuer = z.string().url().parse(options.issuer)
  const pollMs = z
    .number()
    .int()
    .min(100)
    .max(30_000)
    .parse(options.pollMs ?? 1000)
  const projectLimit = z
    .number()
    .int()
    .min(1)
    .max(100)
    .parse(options.projectLimit ?? 10)
  async function runOnce(signal: AbortSignal) {
    return domainResult(async () => {
      if (signal.aborted) return []
      const candidates = await options.pool.query<Record<string, unknown>>(
        `SELECT p.id AS "projectId",pm.subject
         FROM project_assistant.projects p
         LEFT JOIN project_assistant.context_sync_outbox o ON o.project_id=p.id AND o.context_version=p.context_version
         JOIN project_assistant.project_members pm ON pm.project_id=p.id AND pm.subject=coalesce(o.subject,p.owner_subject)
         LEFT JOIN project_assistant.memory_sync_claims c ON c.project_id=p.id
         WHERE p.status='active' AND pm.status='active'
           AND (c.project_id IS NULL OR c.lease_until<=clock_timestamp())
           AND ((o.id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM project_assistant.memory_sync_versions v WHERE v.outbox_id=o.id))
             OR EXISTS (SELECT 1 FROM project_assistant.memory_bindings b
               WHERE b.project_id=p.id AND b.subject=pm.subject AND b.next_attempt_at<=clock_timestamp())
             OR EXISTS (SELECT 1 FROM project_assistant.memory_discussion_messages d
               WHERE d.project_id=p.id AND d.context_version=p.context_version AND NOT EXISTS
                 (SELECT 1 FROM project_assistant.memory_bindings b WHERE b.project_id=p.id AND b.subject=pm.subject
                  AND b.context_version=p.context_version AND b.discussion_attempt_id=d.attempt_id)))
         ORDER BY coalesce(c.lease_until,'-infinity'::timestamptz),o.created_at NULLS FIRST,p.id LIMIT $1`,
        [projectLimit]
      )
      const rows = z
        .array(z.object({ projectId: ProjectIdSchema, subject: SubjectSchema }))
        .parse(candidates.rows)
      const reports = []
      for (const row of rows) {
        if (signal.aborted) break
        const identity = IdentitySchema.parse({
          kind: 'project-assistant-user',
          issuer,
          subject: row.subject
        })
        const result = await options.sync.syncProject({
          identity,
          projectId: row.projectId,
          signal
        })
        reports.push({ projectId: row.projectId, result })
      }
      return reports
    })
  }
  return {
    runOnce,
    async run(signal: AbortSignal) {
      while (!signal.aborted) {
        const result = await runOnce(signal)
        if (result.kind === 'error') throw new Error('Memory synchronization worker unavailable')
        try {
          await delay(pollMs, undefined, { signal })
        } catch {
          if (!signal.aborted) throw new Error('Memory synchronization worker interrupted')
        }
      }
    }
  }
}
