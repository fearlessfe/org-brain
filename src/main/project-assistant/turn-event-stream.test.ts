import { setTimeout as delay } from 'node:timers/promises'
import { createProjectAssistantClient } from './project-assistant-client'
import { describe, expect, it } from 'vitest'
import {
  WatchTurnSchema,
  type Result,
  type TurnEvent
} from '@orca-cloud/project-assistant-contract'
import { fixture, memoryStore, stored, TURN_ID, ATTEMPT_ID } from './client-test-fixture'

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
    const f = await fixture(async (_request, response) => {
      connections++
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.flushHeaders()
      await delay(600)
      response.end(frame(1, true))
    }, memoryStore(stored()))
    const client = createProjectAssistantClient({
      config: { ...f.config, timeoutMs: 100 },
      credentialStore: memoryStore(stored())
    })
    try {
      const result = await new Promise<Result<TurnEvent>>((resolve, reject) => {
        void client.bridge.watchTurn({ turnId: TURN_ID }, resolve).then((subscription) => {
          if (subscription.kind === 'error') {
            reject(subscription.error)
          }
        }, reject)
      })
      expect(result).toEqual({ kind: 'ok', value: event(1, true) })
      expect(connections).toBe(1)
    } finally {
      client.dispose()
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
