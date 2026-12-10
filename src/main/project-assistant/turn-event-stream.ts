import { unrefTimer } from '../../shared/timers/unref-timer'
import { delayUnlessAborted } from '../../shared/concurrency/abort-aware-delay'
import {
  API_PREFIX,
  OperationSchemas,
  REVOCATION_ERRORS_HEADER,
  SseEventIdSchema,
  TurnEventSchema,
  WatchTurnSchema,
  formatSseEventId,
  type Result,
  type TurnEvent
} from '@orca-cloud/project-assistant-contract'
import { AssistantClientError, clientError, failure, resultOf } from './client-protocol'
import { isTerminalTurnEvent } from '../../shared/project-assistant-ipc'
import type { HttpTransport } from './http-transport'
import type { SessionOwner } from './session-owner'

async function readFrames(
  response: Response,
  signal: AbortSignal,
  receive: (id: string, data: string) => void
) {
  if (!response.headers.get('content-type')?.startsWith('text/event-stream') || !response.body) {
    await response.body?.cancel()
    throw clientError('service-unavailable', 'Invalid event stream')
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let id = ''
  let data: string[] = []
  let frameSize = 0
  try {
    while (!signal.aborted) {
      let idle = false
      const deadline = setTimeout(() => {
        idle = true
        void reader.cancel().catch(() => undefined)
      }, 30_000)
      unrefTimer(deadline)
      const chunk = await reader.read().finally(() => clearTimeout(deadline))
      if (idle) {
        // A silent connection says nothing about generation; replay the same persisted cursor.
        throw clientError('service-unavailable', 'Event stream stopped responding', true)
      }
      if (chunk.done) {
        break
      }
      buffer += decoder.decode(chunk.value, { stream: true })
      if (buffer.length + frameSize > 300_000) {
        throw clientError('service-unavailable', 'Event frame too large')
      }
      for (;;) {
        const match = /\r\n|\n|\r/.exec(buffer)
        if (!match || (match[0] === '\r' && match.index === buffer.length - 1)) {
          break
        }
        const line = buffer.slice(0, match.index)
        buffer = buffer.slice(match.index + match[0].length)
        if (!line) {
          if (data.length) {
            receive(id, data.join('\n'))
          }
          id = ''
          data = []
          frameSize = 0
        } else if (!line.startsWith(':')) {
          frameSize += line.length
          const separator = line.indexOf(':')
          const field = separator === -1 ? line : line.slice(0, separator)
          const value = separator === -1 ? '' : line.slice(separator + 1).replace(/^ /, '')
          if (field === 'id') {
            id = value
          }
          if (field === 'data') {
            data.push(value)
          }
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}
export function createTurnWatcher(owner: SessionOwner, http: HttpTransport) {
  return (raw: unknown, listener: (event: Result<TurnEvent>) => void) =>
    resultOf(async () => {
      const input = WatchTurnSchema.parse(raw)
      const ticket = owner.snapshot()
      const local = new AbortController()
      const signal = AbortSignal.any([ticket.signal, local.signal])
      let sequence = input.after?.sequence ?? 0
      let terminal = false
      let retries = 0
      const turn = OperationSchemas.getTurn.output.parse(
        await owner.withSession(ticket.generation, (session) =>
          http.json({
            kind: 'api',
            path: `${API_PREFIX}/operations/getTurn`,
            body: { turnId: input.turnId },
            headers: { [REVOCATION_ERRORS_HEADER]: '1' },
            token: session.accessToken,
            signal
          })
        )
      )
      owner.check(ticket.generation)
      if (turn.id !== input.turnId) {
        throw clientError('service-unavailable', 'Event turn mismatch')
      }
      async function connect() {
        const response = await owner.withSession(ticket.generation, (session) =>
          http.open({
            kind: 'api',
            path: `${API_PREFIX}/turns/${input.turnId}/events`,
            method: 'GET',
            token: session.accessToken,
            headers: {
              Accept: 'text/event-stream',
              'Last-Event-ID': formatSseEventId({ turnId: input.turnId, sequence }),
              [REVOCATION_ERRORS_HEADER]: '1'
            },
            signal
          })
        )
        try {
          owner.check(ticket.generation)
        } catch (error) {
          await response.body?.cancel()
          throw error
        }
        return response
      }
      const initial = await connect()
      function receive(id: string, data: string) {
        owner.check(ticket.generation)
        if (signal.aborted) {
          return
        }
        const cursor = SseEventIdSchema.parse(id)
        const event = TurnEventSchema.parse(JSON.parse(data))
        if (
          cursor.turnId !== input.turnId ||
          event.turnId !== input.turnId ||
          cursor.sequence !== event.sequence
        ) {
          throw clientError('service-unavailable', 'Event cursor mismatch')
        }
        if (sequence >= event.sequence) {
          return
        }
        if (event.sequence !== sequence + 1) {
          throw clientError('cursor-expired', 'Event history requires reload')
        }
        sequence = event.sequence
        retries = 0
        // Advance the persisted cursor across old attempts without closing the current stream.
        if (event.attemptId !== turn.attempt.id) {
          return
        }
        if (isTerminalTurnEvent(event)) {
          terminal = true
        }
        listener({ kind: 'ok', value: event })
        if (terminal) {
          local.abort()
        }
      }
      async function consume() {
        let response: Response | undefined = initial
        while (!signal.aborted) {
          try {
            response ??= await connect()
            await readFrames(response, signal, receive)
            response = undefined
            if (terminal || signal.aborted) {
              return
            }
          } catch (error) {
            response = undefined
            if (signal.aborted) {
              return
            }
            if (error instanceof AssistantClientError && !error.error.retryable) {
              throw error
            }
          }
          if (++retries > 3) {
            throw clientError('service-unavailable', 'Event stream disconnected', true)
          }
          await delayUnlessAborted(250 * retries, signal)
          signal.throwIfAborted()
        }
      }
      void consume().catch((error: unknown) => {
        if (!signal.aborted) {
          listener(failure(error))
          local.abort()
        }
      })
      return {
        unsubscribe() {
          local.abort()
        }
      }
    })
}
