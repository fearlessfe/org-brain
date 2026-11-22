import { clientResponseParts } from './client-response-parts.js'
import { setTimeout as delay } from 'node:timers/promises'
import {
  API_PREFIX,
  ERROR_HTTP_STATUS,
  OperationSchemas,
  RESPONSE_PARTS_HEADER,
  USER_REQUESTS_HEADER,
  SseEventIdSchema,
  TurnIdSchema,
  formatSseEventId,
  type Identity,
  type Result
} from '@orca-cloud/project-assistant-contract'
import { Hono, type MiddlewareHandler } from 'hono'
import { streamSSE } from 'hono/streaming'
import { decodeJwt } from 'jose'
import type { ZodType } from 'zod'
import type { IdentityVerifier } from '../identity/supabase-identity.js'
import type { GenerationDomain } from '../generation/generation-domain.js'

type Environment = { Variables: { identity: Identity } }
export function createTurnRoutes(options: {
  domain: Pick<GenerationDomain, 'submitTurn' | 'getTurn' | 'cancelTurn' | 'retryTurn' | 'readEvents'>
  authBoundary: MiddlewareHandler<Environment>
  verifier: IdentityVerifier
  pollMs?: number
  heartbeatMs?: number
}) {
  const app = new Hono<Environment>()
  app.use(`${API_PREFIX}/turns/*`, options.authBoundary)
  function route<Input, Output>(
    operation: string,
    schema: ZodType<Input>,
    run: (input: { identity: Identity; input: Input }) => Promise<Result<Output>>
  ) {
    app.post(`${API_PREFIX}/operations/${operation}`, options.authBoundary, async (c) => {
      const body: unknown = await c.req.json().catch(() => undefined)
      const parsed = schema.safeParse(body)
      if (!parsed.success)
        return c.json(
          { error: { code: 'invalid-input', message: 'Invalid request', retryable: false } },
          400
        )
      const result = await run({ identity: c.get('identity'), input: parsed.data })
      return result.kind === 'ok'
        ? c.json(result.value)
        : c.json({ error: result.error }, ERROR_HTTP_STATUS[result.error.code])
    })
  }
  route('submitTurn', OperationSchemas.submitTurn.input, options.domain.submitTurn)
  route('getTurn', OperationSchemas.getTurn.input, options.domain.getTurn)
  route('cancelTurn', OperationSchemas.cancelTurn.input, options.domain.cancelTurn)
  route('retryTurn', OperationSchemas.retryTurn.input, options.domain.retryTurn)
  app.get(`${API_PREFIX}/turns/:turnId/events`, async (c) => {
    const turn = TurnIdSchema.safeParse(c.req.param('turnId'))
    const cursor = SseEventIdSchema.safeParse(
      c.req.header('Last-Event-ID') ?? `${c.req.param('turnId')}:0`
    )
    if (!turn.success || !cursor.success || cursor.data.turnId !== turn.data)
      return c.json(
        { error: { code: 'invalid-input', message: 'Invalid event cursor', retryable: false } },
        400
      )
    const identity = c.get('identity'),
      turnId = turn.data
    const token = /^Bearer ([^\s,]+)$/i.exec(c.req.header('Authorization') ?? '')?.[1]
    // The route's auth boundary already verified this token and its required expiry.
    const expiresAt = token && decodeJwt(token).exp
    if (!token || !expiresAt)
      return c.json(
        {
          error: { code: 'unauthenticated', message: 'Authentication required', retryable: false }
        },
        401
      )
    let sequence = cursor.data.sequence
    let batch = await options.domain.readEvents({
      identity,
      input: { turnId, after: { turnId, sequence } }
    })
    if (batch.kind === 'error')
      return c.json({ error: batch.error }, ERROR_HTTP_STATUS[batch.error.code])
    return streamSSE(c, async (stream) => {
      const stop = new AbortController()
      stream.onAbort(() => stop.abort())
      let lastWrite = 0
      try {
        while (!stop.signal.aborted && Date.now() < expiresAt * 1000) {
          if (batch.kind === 'error') break
          const heartbeatDue = Date.now() - lastWrite >= (options.heartbeatMs ?? 10_000)
          if (batch.value.events.length || heartbeatDue) {
            const verified = await options.verifier.verifyAccessToken(token)
            if (
              verified.kind === 'error' ||
              verified.value.subject !== identity.subject ||
              verified.value.issuer !== identity.issuer
            )
              break
          }
          for (const event of batch.value.events) {
            const payload = event.event
            const published =
              payload.kind === 'checkpoint'
                ? {
                    ...event,
                    event: {
                      kind: payload.kind,
                      text: payload.text,
                      state: payload.state,
                      ...(c.req.header(RESPONSE_PARTS_HEADER) === '1' && payload.parts
                        ? {
                            parts: clientResponseParts(
                              payload.parts,
                              c.req.header(USER_REQUESTS_HEADER)
                            )
                          }
                        : {})
                    }
                  }
                : event
            await stream.writeSSE({
              id: formatSseEventId({ turnId: event.turnId, sequence: event.sequence }),
              data: JSON.stringify(published)
            })
            lastWrite = Date.now()
            sequence = event.sequence
          }
          if (batch.value.terminal && !batch.value.hasMore) break
          if (heartbeatDue && !batch.value.events.length) {
            await stream.write(': keep-alive\n\n')
            lastWrite = Date.now()
          }
          if (!batch.value.hasMore)
            await delay(options.pollMs ?? 250, undefined, { signal: stop.signal })
          batch = await options.domain.readEvents({
            identity,
            input: { turnId, after: { turnId, sequence } }
          })
        }
      } catch {
        stop.abort()
      }
    })
  })
  return app
}
