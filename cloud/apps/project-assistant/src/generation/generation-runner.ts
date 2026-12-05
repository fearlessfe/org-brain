import { setTimeout as delay } from 'node:timers/promises'
import {
  appendResponseText,
  applyResponseActivity,
  ResponsePartsSchema,
  type ResponsePart,
  type Identity,
  type Result,
  type Snapshot,
  type TurnId,
  type ApiError
} from '@orca-cloud/project-assistant-contract'
import type { ModelPort } from '../ports/model.js'
import type { GenerationClaim } from '../ports/generation.js'
import type { GenerationDomain } from './generation-domain.js'
import { preparePlanInput } from '../project-domain/plan-input.js'
import { LeaseSchema } from './generation-claims.js'

export function createGenerationRunner(options: {
  domain: GenerationDomain
  model: Pick<ModelPort, 'stream'> & Partial<Pick<ModelPort, 'countTokens'>>
  workerId: string
  leaseMs: number
  prepare: (input: { claim: GenerationClaim; signal: AbortSignal }) => Promise<Result<Snapshot>>
}) {
  const leaseMs = LeaseSchema.parse(options.leaseMs)
  return async function run(input: {
    identity: Identity
    turnId: TurnId
    signal: AbortSignal
  }): Promise<Result<{ turnId: TurnId }>> {
    if (input.signal.aborted)
      return { kind: 'error', error: { code: 'cancelled', message: 'Cancelled', retryable: false } }
    const claimed = await options.domain.claim({ ...input, workerId: options.workerId, leaseMs })
    if (claimed.kind === 'error') return claimed
    const claim = claimed.value
    const local = new AbortController(),
      heartbeatStop = new AbortController()
    const signal = AbortSignal.any([input.signal, local.signal])
    const heartbeat = (async () => {
      while (!heartbeatStop.signal.aborted) {
        try {
          await delay(Math.min(1000, Math.floor(leaseMs / 3)), undefined, {
            signal: heartbeatStop.signal
          })
        } catch {
          return
        }
        if (heartbeatStop.signal.aborted) return
        const renewed = await options.domain.renew({ claim, leaseMs })
        if (renewed.kind === 'error') {
          local.abort()
          return
        }
      }
    })()
    async function failure(error: ApiError) {
      const saved = await options.domain.fail({ claim, error })
      return saved.kind === 'error' ? saved : ({ kind: 'error', error } as const)
    }
    try {
      const prepared = await options.prepare({ claim, signal })
      if (signal.aborted)
        return {
          kind: 'error',
          error: { code: 'cancelled', message: 'Generation no longer active', retryable: false }
        }
      if (prepared.kind === 'error') return failure(prepared.error)
      let snapshot = prepared.value
      const turn = await options.domain.getTurn({
        identity: input.identity,
        input: { turnId: input.turnId }
      })
      if (turn.kind === 'error') return failure(turn.error)
      if (turn.value.mode.kind !== 'chat') {
        if (!options.model.countTokens)
          return failure({
            code: 'unsupported-capability',
            message: 'Plan token counter required',
            retryable: false
          })
        const planInput = await preparePlanInput({
          snapshot,
          mode: turn.value.mode,
          model: { countTokens: options.model.countTokens.bind(options.model) },
          signal
        })
        if (planInput.kind === 'error') return failure(planInput.error)
        snapshot = planInput.value
      }
      const saved = await options.domain.commit({ claim, change: { kind: 'snapshot', snapshot } })
      if (saved.kind === 'error') return failure(saved.error)
      let text = '',
        checkpoint = saved.value.sequence,
        lastCheckpoint = 0
      const parts: ResponsePart[] = []
      const flush = async () => {
        const committed = await options.domain.commit({
          claim,
          change: {
            kind: 'checkpoint',
            event: {
              kind: 'checkpoint',
              text,
              parts,
              state: { kind: 'streaming', snapshotId: snapshot.id, checkpoint }
            }
          }
        })
        if (committed.kind === 'ok') {
          checkpoint = committed.value.sequence
          lastCheckpoint = Date.now()
        } else local.abort()
        return committed
      }
      for await (const event of options.model.stream({ snapshot, signal })) {
        if (signal.aborted) break
        if (event.kind === 'delta' || event.kind === 'activity') {
          if (event.kind === 'delta') {
            text += event.text
            appendResponseText(parts, event.text)
          } else applyResponseActivity(parts, event.activity)
          if (
            text.length > 128_000 ||
            !ResponsePartsSchema.safeParse(parts).success ||
            JSON.stringify(parts).length > 128_000
          )
            return failure({
              code: 'input-too-large',
              message: 'Response exceeds storage limit',
              retryable: false
            })
          if (Date.now() - lastCheckpoint >= 100) {
            const saved = await flush()
            if (saved.kind === 'error') return failure(saved.error)
          }
        } else if (event.kind === 'error') {
          const saved = await flush()
          return failure(saved.kind === 'error' ? saved.error : event.error)
        } else {
          const saved = await flush()
          if (saved.kind === 'error') return failure(saved.error)
          if (event.reason !== 'complete' || !text.length)
            return failure({
              code: 'model-failed',
              message: 'Model response incomplete',
              retryable: true
            })
          const completed = await options.domain.commit({
            claim,
            change: { kind: 'complete', text, usage: event.usage, plan: null }
          })
          return completed.kind === 'error'
            ? failure(completed.error)
            : { kind: 'ok', value: { turnId: input.turnId } }
        }
      }
      if (!signal.aborted) {
        await flush()
        await options.domain.interrupt({ claim })
      }
      return {
        kind: 'error',
        error: {
          code: signal.aborted ? 'cancelled' : 'model-failed',
          message: 'Generation interrupted',
          retryable: !signal.aborted
        }
      }
    } catch {
      if (!signal.aborted) await options.domain.interrupt({ claim })
      return {
        kind: 'error',
        error: {
          code: signal.aborted ? 'cancelled' : 'service-unavailable',
          message: 'Generation interrupted',
          retryable: !signal.aborted
        }
      }
    } finally {
      local.abort()
      heartbeatStop.abort()
      await heartbeat
    }
  }
}
