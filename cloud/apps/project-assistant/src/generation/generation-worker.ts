import { setTimeout as delay } from 'node:timers/promises'
import { IdentitySchema, TurnIdSchema } from '@orca-cloud/project-assistant-contract'
import type { Pool } from 'pg'
import { z } from 'zod'
import type { GenerationDomain } from './generation-domain.js'
import type { createGenerationRunner } from './generation-runner.js'

export function createGenerationWorker(options: {
  pool: Pool
  domain: GenerationDomain
  run: ReturnType<typeof createGenerationRunner>
  issuer: string
  pollMs?: number
}) {
  const issuer = z.string().url().parse(options.issuer)
  const pollMs = z
    .number()
    .int()
    .min(100)
    .max(30_000)
    .parse(options.pollMs ?? 500)
  return async function run(signal: AbortSignal) {
    while (!signal.aborted) {
      const recovered = await options.domain.recoverExpired()
      if (recovered.kind === 'error') throw new Error('Generation recovery unavailable')
      const rows = z.array(z.object({ turnId: TurnIdSchema, subject: z.string().uuid() })).parse(
        (
          await options.pool.query<Record<string, unknown>>(
            `SELECT t.id AS "turnId",t.requested_by AS subject FROM project_assistant.turns t
         JOIN project_assistant.generation_attempts a ON a.id=t.current_attempt_id
         JOIN project_assistant.project_members pm ON pm.project_id=t.project_id AND pm.subject=t.requested_by
         JOIN project_assistant.projects p ON p.id=t.project_id
         WHERE t.active AND a.state->>'kind'='queued' AND pm.status='active' AND p.status='active'
         ORDER BY a.created_at,a.id LIMIT 10`
          )
        ).rows
      )
      for (const row of rows) {
        if (signal.aborted) break
        const identity = IdentitySchema.parse({
          kind: 'project-assistant-user',
          issuer,
          subject: row.subject
        })
        await options.run({ identity, turnId: row.turnId, signal })
      }
      try {
        await delay(pollMs, undefined, { signal })
      } catch {
        if (!signal.aborted) throw new Error('Generation worker interrupted')
      }
    }
  }
}
