import { setTimeout as delay } from 'node:timers/promises'
import { IdentitySchema, TurnIdSchema } from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'
import type { GenerationDomain } from './generation-domain.js'
import type { createGenerationRunner } from './generation-runner.js'

export function createGenerationWorker(options: {
  pool: { query(sql: string, values: unknown[]): Promise<{ rows: unknown[] }> }
  domain: Pick<GenerationDomain, 'recoverExpired'>
  run: ReturnType<typeof createGenerationRunner>
  piChatEnabled?: boolean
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
    const runningCli = new Map<string, Promise<void>>()
    let failed = false
    try {
      while (!signal.aborted) {
        if (failed) throw new Error('Generation worker unavailable')
        const recovered = await options.domain.recoverExpired()
        if (recovered.kind === 'error') throw new Error('Generation recovery unavailable')
        const rows = z
          .array(
            z.object({ turnId: TurnIdSchema, subject: z.string().uuid(), roomCli: z.boolean() })
          )
          .parse(
            (
              await options.pool.query(
                `SELECT "turnId",subject,"roomCli" FROM (
                 SELECT DISTINCT ON (h.requested_by, (t.room_cli IS NOT NULL)) h.turn_id AS "turnId", h.requested_by AS subject, (t.room_cli IS NOT NULL) AS "roomCli", h.created_at
                   FROM project_assistant.generation_heads_v2 h
                   JOIN project_assistant.turns t ON t.id=h.turn_id
                   JOIN project_assistant.visible_room_members member
                     ON member.conversation_id=h.conversation_id AND member.subject=h.requested_by
                   JOIN project_assistant.projects p ON p.id=member.project_id
                  WHERE h.state='queued' AND p.status='active' ${options.piChatEnabled ? '' : 'AND NOT h.pi_chat'}
                    AND ((t.room_cli IS NULL AND $1 AND h.requested_by <> ALL($2::uuid[]))
                      OR (t.room_cli IS NOT NULL AND $3 AND h.requested_by <> ALL($4::uuid[])))
                  ORDER BY h.requested_by,(t.room_cli IS NOT NULL),h.created_at,h.turn_id
               ) queued ORDER BY created_at,"turnId" LIMIT 100`,
                [
                  running.size < concurrency,
                  [...running.keys()],
                  runningCli.size < concurrency,
                  [...runningCli.keys()]
                ]
              )
            ).rows
          )
        for (const row of rows) {
          if (signal.aborted) break
          const lane = row.roomCli ? runningCli : running
          if (lane.size >= concurrency || lane.has(row.subject)) continue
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
              lane.delete(row.subject)
            }
          })
          lane.set(row.subject, task)
        }
        try {
          await delay(pollMs, undefined, { signal })
        } catch {
          if (!signal.aborted) throw new Error('Generation worker interrupted')
        }
      }
    } finally {
      local.abort()
      await Promise.allSettled([...running.values(), ...runningCli.values()])
    }
  }
}
