import { setTimeout as delay } from 'node:timers/promises'
import { ProjectChangeSchema } from '@orca-cloud/project-assistant-contract'
import type { Pool } from 'pg'
import { z } from 'zod'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { fail } from '../project-domain/domain-error.js'
import { requestRealtimePublication } from './realtime-http.js'

const PublisherConfigSchema = z
  .object({
    publishUrl: z.string().url(),
    serviceRoleKey: z.string().min(1).max(8192),
    tenantHost: z
      .string()
      .regex(/^[a-zA-Z0-9.-]+$/)
      .max(253)
      .optional(),
    allowInsecureHttp: z.boolean().default(false)
  })
  .strict()

export function parseRealtimePublisherConfiguration(input: unknown) {
  const parsed = PublisherConfigSchema.safeParse(input)
  if (!parsed.success) throw new Error('Invalid project notification publisher configuration')
  const config = parsed.data
  const url = new URL(config.publishUrl)
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== 'https:' && !(config.allowInsecureHttp && url.protocol === 'http:'))
  )
    throw new Error('Invalid project notification publisher configuration')
  return config
}

export function createRealtimePublisher(input: {
  pool: Pool
  config: z.input<typeof PublisherConfigSchema>
  request?: typeof fetch
}) {
  const config = parseRealtimePublisherConfiguration(input.config)
  const url = new URL(config.publishUrl)
  const request = input.request ?? requestRealtimePublication

  async function publishOne(signal: AbortSignal) {
    return domainTransaction(input.pool, async (client) => {
      if (signal.aborted) throw signal.reason
      const pending = await client.query<Record<string, unknown>>(
        `SELECT project_id AS "projectId", sequence::float8 AS sequence, kind
         FROM project_assistant.project_changes WHERE published_at IS NULL
         ORDER BY created_at, project_id, sequence LIMIT 1 FOR UPDATE SKIP LOCKED`
      )
      if (!pending.rows[0]) return false
      const change = ProjectChangeSchema.parse(pending.rows[0])
      try {
        const response = await request(url.href, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
          headers: {
            'Content-Type': 'application/json',
            apikey: config.serviceRoleKey,
            Authorization: `Bearer ${config.serviceRoleKey}`,
            ...(config.tenantHost ? { Host: config.tenantHost } : {})
          },
          body: JSON.stringify({
            messages: [
              {
                topic: `project-assistant:project:${change.projectId}`,
                event: 'project-change',
                private: true,
                payload: change
              }
            ]
          })
        })
        await response.body?.cancel()
        if (!response.ok) fail('service-unavailable')
      } catch {
        fail('service-unavailable')
      }
      await client.query(
        `UPDATE project_assistant.project_changes SET published_at = clock_timestamp()
         WHERE project_id = $1 AND sequence = $2`,
        [change.projectId, change.sequence]
      )
      return true
    })
  }
  async function flush(options: { signal: AbortSignal; limit?: number }) {
    const limit = options.limit ?? 100
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) fail('invalid-input')
    let published = 0
    while (published < limit && !options.signal.aborted && (await publishOne(options.signal)))
      published += 1
    return { published }
  }
  return {
    flush,
    async run(options: { signal: AbortSignal; intervalMs?: number }) {
      const interval = options.intervalMs ?? 1000
      if (!Number.isSafeInteger(interval) || interval < 100 || interval > 60_000)
        fail('invalid-input')
      while (!options.signal.aborted) {
        await flush({ signal: options.signal }).catch(() => undefined)
        await delay(interval, undefined, { signal: options.signal }).catch(() => undefined)
      }
    }
  }
}
