import { setTimeout as delay } from 'node:timers/promises'
import { IdentitySchema, TurnIdSchema } from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'
import type { GenerationDomain } from './generation-domain.js'
import type { createGenerationRunner } from './generation-runner.js'

export function createGenerationWorker(options: {
  pool: { query(sql: string): Promise<{ rows: unknown[] }> }
  domain: Pick<GenerationDomain, 'recoverExpired'>
  run: ReturnType<typeof createGenerationRunner>
  issuer: string
  pollMs?: number
  concurrency?: number
}) {
  const issuer = z.string().url().parse(options.issuer)
  const pollMs = z
    .number()
    .int()
    .min(100)
    .max(30_000)
    .parse(options.pollMs ?? 500)
  return async function run(parentSignal: AbortSignal) {
    const local = new AbortController()
    const signal = AbortSignal.any([parentSignal, local.signal])
    const concurrency = z
      .number()
      .int()
      .min(1)
      .max(16)
      .parse(options.concurrency ?? 4)
    const running = new Map<string, Promise<void>>()
    let failed = false
    try {
      while (!signal.aborted) {
        if (failed) throw new Error('Generation worker unavailable')
        const recovered = await options.domain.recoverExpired()
        if (recovered.kind === 'error') throw new Error('Generation recovery unavailable')
        const rows = z.array(z.object({ turnId: TurnIdSchema, subject: z.string().uuid() })).parse(
          (
            await options.pool.query(
              `SELECT "turnId",subject FROM (SELECT DISTINCT ON(t.requested_by) t.id AS "turnId",t.requested_by AS subject,a.created_at FROM project_assistant.turns t
         JOIN project_assistant.generation_attempts a ON a.id=t.current_attempt_id
         JOIN project_assistant.project_members pm ON pm.project_id=t.project_id AND pm.subject=t.requested_by
         JOIN project_assistant.projects p ON p.id=t.project_id
         WHERE t.active AND a.state->>'kind'='queued' AND pm.status='active' AND p.status='active'
         ORDER BY t.requested_by,a.created_at,a.id) queued ORDER BY created_at,"turnId" LIMIT 100`
            )
          ).rows
        )
        for (const row of rows) {
          if (signal.aborted) break
          if (running.size >= concurrency) break
          if (running.has(row.subject)) continue
          const identity = IdentitySchema.parse({
            kind: 'project-assistant-user',
            issuer,
            subject: row.subject
          })
          const task = Promise.resolve().then(async () => {
            try {
              await options.run({ identity, turnId: row.turnId, signal })
            } catch {
              failed = true
            } finally {
              running.delete(row.subject)
            }
          })
          running.set(row.subject, task)
        }
        try {
          await delay(pollMs, undefined, { signal })
        } catch {
          if (!signal.aborted) throw new Error('Generation worker interrupted')
        }
      }
    } finally {
      local.abort()
      await Promise.allSettled(running.values())
    }
  }
}
