import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import {
  ConversationIdSchema,
  IdentitySchema,
  SubjectSchema
} from '@orca-cloud/project-assistant-contract'
import type { Pool } from 'pg'
import { z } from 'zod'
import type { MemoryBackend } from '../ports/memory.js'
import { MemoryObservationSchema } from '../ports/memory.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { MemoryBindingSchema, bindingColumns } from './memory-source-state.js'
import { prepareHistoryProjection } from './history-projection.js'
import { DomainError } from '../project-domain/domain-error.js'

export function createHistorySync(options: {
  pool: Pool
  memory: NonNullable<MemoryBackend['history']>
  issuer: string
}) {
  const owner = randomUUID()
  const runOnce = async (signal: AbortSignal) => {
    if (signal.aborted) return false
    const page = await options.pool.query<Record<string, unknown>>(
      `SELECT c.id AS "conversationId",reader.subject FROM project_assistant.conversations c
       JOIN project_assistant.projects p ON p.id=c.project_id AND p.status='active'
       JOIN project_assistant.long_conversation_workspaces w ON w.project_id=p.id AND w.enabled
       JOIN LATERAL(SELECT cp.subject FROM project_assistant.conversation_participants cp
         JOIN project_assistant.project_members pm ON pm.project_id=p.id AND pm.subject=cp.subject AND pm.status='active'
         WHERE cp.conversation_id=c.id AND cp.kind='user' ORDER BY cp.subject LIMIT 1) reader ON true
       LEFT JOIN project_assistant.discussion_history_projection progress ON progress.conversation_id=c.id
       WHERE EXISTS(SELECT 1 FROM project_assistant.conversation_completion_events e WHERE e.conversation_id=c.id AND e.id>coalesce(progress.cursor,0))
       ORDER BY c.id LIMIT 1`
    )
    if (page.rows[0]) {
      const row = z
        .object({ conversationId: ConversationIdSchema, subject: SubjectSchema })
        .parse(page.rows[0])
      const identity = IdentitySchema.parse({
        kind: 'project-assistant-user',
        issuer: options.issuer,
        subject: row.subject
      })
      await domainTransaction(options.pool, (client) =>
        prepareHistoryProjection({ ...row, identity, client, fitsWrite: options.memory.fitsWrite })
      ).catch((error: unknown) => {
        if (
          error instanceof DomainError &&
          ['not-found', 'project-archived'].includes(error.detail.code)
        )
          return
        throw error
      })
    }
    const claimed = await domainTransaction(options.pool, async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `WITH due AS (SELECT b.id FROM project_assistant.memory_history_bindings b
         JOIN project_assistant.conversation_completion_events e ON e.id=b.source_event_id
         JOIN project_assistant.long_conversation_workspaces w ON w.project_id=b.project_id
         JOIN project_assistant.projects p ON p.id=b.project_id
         WHERE b.state<>'retired' AND b.next_attempt_at<=clock_timestamp()
           AND (NOT e.valid OR (w.enabled AND p.status='active' AND EXISTS(
             SELECT 1 FROM project_assistant.conversation_participants cp
             JOIN project_assistant.project_members pm ON pm.project_id=p.id AND pm.subject=cp.subject AND pm.status='active'
             WHERE cp.conversation_id=e.conversation_id AND cp.kind='user')))
           AND (b.lease_until IS NULL OR b.lease_until<=clock_timestamp())
         ORDER BY b.next_attempt_at,b.id LIMIT 4 FOR UPDATE OF b SKIP LOCKED)
         UPDATE project_assistant.memory_history_bindings b SET worker_id=$1,generation=generation+1,
           lease_until=clock_timestamp()+interval '60 seconds' FROM due WHERE b.id=due.id RETURNING b.id`,
        [owner]
      )
      if (!result.rows.length) return []
      return (
        await client.query<Record<string, unknown>>(
          `SELECT ${bindingColumns},generation,valid FROM (SELECT b.*,e.valid FROM project_assistant.memory_history_bindings b
         JOIN project_assistant.conversation_completion_events e ON e.id=b.source_event_id WHERE b.id=ANY($1::uuid[])) claimed`,
          [result.rows.map((row) => z.object({ id: z.string().uuid() }).parse(row).id)]
        )
      ).rows.map((row) => ({
        ...MemoryBindingSchema.parse(row),
        ...z.object({ generation: z.coerce.number(), valid: z.boolean() }).parse(row)
      }))
    })
    for (const binding of claimed) {
      if (signal.aborted) break
      const write = {
        scope: { projectId: binding.projectId, subject: binding.subject },
        requestId: binding.id,
        generation: binding.contextVersion,
        record: binding.record
      }
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
      let state: 'synced' | 'retired' | 'unverifiable' = 'unverifiable'
      let ids = binding.remoteIds
      let reason: 'unavailable' | 'unverified' | null = 'unavailable'
      try {
        const found = MemoryObservationSchema.parse(
          await options.memory.read({ kind: 'lookup', ...write, signal: deadline })
        )
        if (!binding.valid) {
          if (found.kind === 'applied') {
            ids = found.recordIds
            await options.memory.delete({
              scope: write.scope,
              requestId: write.requestId,
              generation: write.generation,
              sources: write.record.sources,
              recordIds: ids,
              signal: deadline
            })
          }
          const after = MemoryObservationSchema.parse(
            await options.memory.read({ kind: 'lookup', ...write, signal: deadline })
          )
          if (after.kind === 'not-observed') {
            state = 'retired'
            ids = []
            reason = null
          }
        } else {
          const written =
            found.kind === 'not-observed'
              ? await options.memory.write({ ...write, signal: deadline })
              : found
          if (written.kind === 'applied') {
            state = 'synced'
            ids = written.recordIds
            reason = null
          }
        }
      } catch {
        /* Leave uncertain writes and deletes retryable. */
      }
      await options.pool.query(
        `UPDATE project_assistant.memory_history_bindings b SET remote_ids=$3,
         state=CASE WHEN NOT e.valid AND $4='synced' THEN 'unverifiable' ELSE $4 END,
         failure_reason=$5,attempts=attempts+1,worker_id=NULL,lease_until=NULL,
         next_attempt_at=clock_timestamp()+CASE WHEN NOT e.valid AND $4='synced' THEN interval '0 seconds'
           WHEN $4='unverifiable' THEN interval '10 seconds' ELSE interval '60 seconds' END
         FROM project_assistant.conversation_completion_events e WHERE b.id=$1 AND e.id=b.source_event_id
           AND b.worker_id=$2 AND b.generation=$6 AND b.lease_until>clock_timestamp()`,
        [binding.id, owner, ids, state, reason, binding.generation]
      )
    }
    return page.rows.length > 0 || claimed.length > 0
  }
  return {
    runOnce,
    async run(signal: AbortSignal) {
      while (!signal.aborted) {
        await runOnce(signal)
        await delay(500, undefined, { signal }).catch((error: unknown) => {
          if (!signal.aborted) throw error
        })
      }
    }
  }
}
