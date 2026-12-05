import { createProjectAssistantClient } from './project-assistant-client'
import { describe, expect, it, vi } from 'vitest'
import {
  WatchTurnSchema,
  type Result,
  type TurnEvent
} from '@orca-cloud/project-assistant-contract'
import {
  fixture as httpFixture,
  json,
  memoryStore,
  stored,
  TURN_ID,
  ATTEMPT_ID,
  SUBJECT_A,
  SUBJECT_B
} from './client-test-fixture'

function fixture(
  handler: Parameters<typeof httpFixture>[0],
  store = memoryStore(stored()),
  attemptId = ATTEMPT_ID
) {
  return httpFixture((request, response) => {
    if (request.url === '/v1/project-assistant/operations/getTurn') {
      json(response, {
        id: TURN_ID,
        conversationId: SUBJECT_B,
        messageId: SUBJECT_A,
        requestedBy: SUBJECT_A,
        requestId: SUBJECT_B,
        inputFingerprint: 'a'.repeat(64),
        mode: { kind: 'chat' },
        attempt: {
          id: attemptId,
          turnId: TURN_ID,
          number: 2,
          state: { kind: 'queued' },
          usage: null
        }
      })
      return
    }
    return handler(request, response)
  }, store)
}

function event(sequence: number, terminal = false) {
  return {
    contractVersion: 1,
    turnId: TURN_ID,
    attemptId: ATTEMPT_ID,
    sequence,
    event: {
      kind: 'checkpoint',
      text: sequence === 1 ? 'hel' : 'hello',
      state: terminal ? { kind: 'cancelled', checkpoint: sequence } : { kind: 'extracting' }
    }
  }
}
function frame(sequence: number, terminal = false) {
  return `id: ${TURN_ID}:${sequence}\r\ndata: ${JSON.stringify(event(sequence, terminal))}\r\n\r\n`
}
describe('project assistant SSE', () => {
  it.each([false, true])(
    'keeps a retried attempt alive after an old cancellation (reconnect=%s)',
    async (reconnect) => {
      const cursors: unknown[] = []
      const latest = { ...event(2, true), attemptId: SUBJECT_B }
      const latestFrame = `id: ${TURN_ID}:2\ndata: ${JSON.stringify(latest)}\n\n`
      const { client } = await fixture(
        (request, response) => {
          cursors.push(request.headers['last-event-id'])
          response.writeHead(200, { 'Content-Type': 'text/event-stream' })
          response.end(
            cursors.length === 1 ? frame(1, true) + (reconnect ? '' : latestFrame) : latestFrame
          )
        },
        memoryStore(stored()),
        SUBJECT_B
      )
      const events: Result<TurnEvent>[] = []
      await new Promise<void>((resolve, reject) => {
        void client.bridge
          .watchTurn({ turnId: TURN_ID }, (result) => {
            events.push(result)
            if (result.kind === 'error' || result.value.sequence === 2) {
              resolve()
            }
          })
          .then((result) => {
            if (result.kind === 'error') {
              reject(result.error)
            }
          }, reject)
      })
      expect(events).toEqual([{ kind: 'ok', value: latest }])
      expect(cursors).toEqual(reconnect ? [`${TURN_ID}:0`, `${TURN_ID}:1`] : [`${TURN_ID}:0`])
    }
  )
  it('reconnects with the persisted cursor, deduplicates and delivers full checkpoint text', async () => {
    const cursors: (string | undefined)[] = []
    const paths: string[] = []
    const { client } = await fixture((request, response) => {
      paths.push(request.url ?? '')
      cursors.push(
        typeof request.headers['last-event-id'] === 'string'
          ? request.headers['last-event-id']
          : undefined
      )
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (cursors.length === 1) {
        const data = frame(1)
        response.write(data.slice(0, 25))
        response.end(data.slice(25))
        return
      }
      response.end(frame(1) + frame(2, true))
    }, memoryStore(stored()))
    const seen: Result<TurnEvent>[] = []
    let finish: (() => void) | undefined
    const done = new Promise<void>((resolve) => {
      finish = resolve
    })
    const subscription = await client.bridge.watchTurn(
      WatchTurnSchema.parse({ turnId: TURN_ID }),
      (value) => {
        seen.push(value)
        if (value.kind === 'error' || value.value.sequence === 2) {
          finish?.()
        }
      }
    )
    expect(subscription.kind).toBe('ok')
    await done
    expect(cursors).toEqual([`${TURN_ID}:0`, `${TURN_ID}:1`])
    expect(seen).toEqual([
      { kind: 'ok', value: event(1) },
      { kind: 'ok', value: event(2, true) }
    ])
    expect(paths.every((path) => path.endsWith('/events'))).toBe(true)
    if (subscription.kind === 'ok') {
      subscription.value.unsubscribe()
    }
  })
  it('delivers a delayed terminal event on one idle connection beyond the request timeout', async () => {
    let connections = 0
    const release = Promise.withResolvers<void>()
    const terminal = Promise.withResolvers<Result<TurnEvent>>()
    const f = await fixture(async (_request, response) => {
      connections++
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.flushHeaders()
      await release.promise
      response.end(frame(1, true))
    }, memoryStore(stored()))
    const client = createProjectAssistantClient({
      config: { ...f.config, timeoutMs: 100 },
      credentialStore: memoryStore(stored())
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const subscription = await client.bridge.watchTurn({ turnId: TURN_ID }, terminal.resolve)
      expect(subscription.kind).toBe('ok')
      await vi.advanceTimersByTimeAsync(600)
      release.resolve()
      expect(await terminal.promise).toEqual({ kind: 'ok', value: event(1, true) })
      expect(connections).toBe(1)
    } finally {
      release.resolve()
      client.dispose()
      vi.useRealTimers()
    }
  })
  it('rejects a stream whose cursor belongs to another turn', async () => {
    const { client } = await fixture((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.end(frame(1).replace(`id: ${TURN_ID}`, `id: ${ATTEMPT_ID}`))
    }, memoryStore(stored()))
    const result = await new Promise<Result<TurnEvent>>((resolve) => {
      void client.bridge.watchTurn(WatchTurnSchema.parse({ turnId: TURN_ID }), resolve)
    })
    expect(result).toMatchObject({ kind: 'error', error: { code: 'service-unavailable' } })
  })
  // The real stream stays silent for its 30-second idle deadline before reconnecting with the cursor.
  it('replays the same turn from its last cursor after a silent stream stalls', async () => {
    const cursors: unknown[] = []
    let firstClosed = false
    const { client } = await fixture((request, response) => {
      cursors.push(request.headers['last-event-id'])
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (cursors.length === 1) {
        response.once('close', () => {
          firstClosed = true
        })
        response.write(frame(1))
      } else {
        response.end(frame(1) + frame(2, true))
      }
    })
    const seen: Result<TurnEvent>[] = []
    await new Promise<void>((resolve, reject) => {
      void client.bridge
        .watchTurn({ turnId: TURN_ID }, (result) => {
          seen.push(result)
          if (result.kind === 'error' || result.value.sequence === 2) {
            resolve()
          }
        })
        .then((result) => {
          if (result.kind === 'error') {
            reject(result.error)
          }
        }, reject)
    })
    expect(cursors).toEqual([`${TURN_ID}:0`, `${TURN_ID}:1`])
    expect(seen).toEqual([
      { kind: 'ok', value: event(1) },
      { kind: 'ok', value: event(2, true) }
    ])
    expect(firstClosed).toBe(true)
  }, 45_000)
  it('exposes cursor expiration instead of silently replaying history', async () => {
    const { client } = await fixture((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.end(frame(2))
    }, memoryStore(stored()))
    const result = await new Promise<Result<TurnEvent>>((resolve) => {
      void client.bridge.watchTurn(WatchTurnSchema.parse({ turnId: TURN_ID }), resolve)
    })
    expect(result).toMatchObject({ kind: 'error', error: { code: 'cursor-expired' } })
  })
})
