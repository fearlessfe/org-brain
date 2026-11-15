import { setTimeout as delay } from 'node:timers/promises'
import type { ConversationId, Result, Snapshot } from '@orca-cloud/project-assistant-contract'
import type { Pool } from 'pg'
import { fail } from '../project-domain/domain-error.js'

type ContinuationSource = { continuation?: { checkpoint: { id: string } | null; hasMore: boolean } }
export async function assembleContinuationInput<T extends ContinuationSource>(options: {
  pool: Pool
  conversationId: ConversationId
  source: T
  readSource: () => Promise<T>
  assemble: (source: T, signal: AbortSignal) => Promise<Result<Snapshot>>
  signal: AbortSignal
}) {
  let source = options.source
  let result = await options.assemble(source, options.signal)
  if (result.kind !== 'error' || result.error.code !== 'input-too-large' || !source.continuation)
    return { source, result }
  await options.pool.query(
    `UPDATE project_assistant.conversation_checkpoint_state SET urgent=true,requested=true,
    next_attempt_at=LEAST(next_attempt_at,clock_timestamp()) WHERE conversation_id=$1`,
    [options.conversationId]
  )
  const waiting = AbortSignal.any([options.signal, AbortSignal.timeout(5000)])
  let checkpointId = source.continuation.checkpoint?.id
  while (!waiting.aborted) {
    try {
      await delay(100, undefined, { signal: waiting })
    } catch {
      break
    }
    source = await options.readSource()
    if (source.continuation?.checkpoint?.id === checkpointId) continue
    checkpointId = source.continuation?.checkpoint?.id
    result = await options.assemble(source, waiting)
    if (
      result.kind === 'ok' ||
      (result.error.code !== 'input-too-large' && result.error.code !== 'cancelled')
    )
      break
  }
  if (options.signal.aborted) fail('cancelled')
  if (result.kind === 'error' && result.error.code === 'cancelled')
    result = {
      kind: 'error',
      error: {
        code: 'input-too-large',
        message: 'Conversation restoration timed out',
        retryable: true
      }
    }
  return { source, result }
}
