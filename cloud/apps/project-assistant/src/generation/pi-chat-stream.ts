import { setTimeout as delay } from 'node:timers/promises'
import type { Pool } from 'pg'
import type { Snapshot } from '@orca-cloud/project-assistant-contract'
import type { ModelPort } from '../ports/model.js'
import type { GenerationClaim } from '../ports/generation.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { requireClaim } from './generation-claims.js'
import { fail } from '../project-domain/domain-error.js'
import { streamPiRoom } from '../conversation-agent/pi-room.js'

export async function* streamClaimedPiChat(options: {
  pool: Pool
  directory: string
  claim: GenerationClaim
  model: ModelPort
  snapshot: Snapshot
  signal: AbortSignal
}): ReturnType<ModelPort['stream']> {
  const { claim, pool, snapshot } = options
  const room = snapshot.currentMessage.conversationId
  const connection = await pool.connect()
  const lost = new AbortController()
  const signal = AbortSignal.any([options.signal, lost.signal])
  const disconnected = () => lost.abort()
  connection.on('error', disconnected)
  let locked = false
  try {
    while (!locked) {
      signal.throwIfAborted()
      const result = await connection.query<{ locked: boolean }>(
        "SELECT pg_try_advisory_lock(hashtextextended('pi-room:' || $1, 0)) AS locked",
        [room]
      )
      locked = result.rows[0]?.locked === true
      if (!locked) await delay(100, undefined, { signal })
    }
    yield* streamPiRoom({
      directory: options.directory,
      snapshot,
      signal,
      bindStore: (storeId) =>
        domainTransaction(pool, async (client) => {
          await requireClaim(client, claim)
          const bound = await client.query(
            `UPDATE project_assistant.conversations SET pi_store_id=$2
           WHERE id=$1 AND (pi_store_id IS NULL OR pi_store_id=$2)`,
            [room, storeId]
          )
          if (bound.rowCount !== 1) fail('service-unavailable')
        }),
      stream: async function* (request) {
        if (claim.generation > 1) {
          const interacted = await domainTransaction(pool, async (client) => {
            await requireClaim(client, claim)
            return (
              (
                await client.query(
                  'SELECT 1 FROM project_assistant.user_requests WHERE attempt_id=$1 LIMIT 1',
                  [claim.attemptId]
                )
              ).rows.length > 0
            )
          })
          if (interacted) {
            yield {
              kind: 'error',
              error: {
                code: 'model-failed',
                message: 'Interrupted user interaction requires an explicit retry.',
                retryable: true
              }
            }
            return
          }
        }
        yield* options.model.stream(request)
      }
    })
  } finally {
    try {
      if (locked && !lost.signal.aborted)
        await connection.query("SELECT pg_advisory_unlock(hashtextextended('pi-room:' || $1, 0))", [
          room
        ])
    } catch {
      lost.abort()
    } finally {
      connection.off('error', disconnected)
      connection.release(lost.signal.aborted)
    }
  }
}
