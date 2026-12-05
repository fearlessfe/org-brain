import { describe, expect, it, vi } from 'vitest'
import { fixture } from './client-test-fixture'
import { createHttpTransport } from './http-transport'
import { parseClientConfig } from './client-config'

describe('project assistant HTTP deadlines', () => {
  it('distinguishes an older missing source endpoint from an authorized not-found response', async () => {
    const f = await fixture((_request, response) => {
      response.writeHead(404).end('Not Found')
    })
    const http = createHttpTransport(parseClientConfig(f.config))
    await expect(
      http.open({
        kind: 'api',
        path: '/v1/operations/getMessage',
        signal: new AbortController().signal
      })
    ).rejects.toMatchObject({ error: { code: 'unsupported-capability' } })

    const denied = await fixture((_request, response) => {
      response.writeHead(404, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          error: { code: 'not-found', message: 'Message not found', retryable: false }
        })
      )
    })
    await expect(
      createHttpTransport(parseClientConfig(denied.config)).open({
        kind: 'api',
        path: '/v1/operations/getMessage',
        signal: new AbortController().signal
      })
    ).rejects.toMatchObject({ error: { code: 'not-found' } })
  })
  it('times out a connection that never returns headers', async () => {
    const f = await fixture(() => {})
    const http = createHttpTransport(parseClientConfig({ ...f.config, timeoutMs: 100 }))
    await expect(
      http.open({ kind: 'api', path: '/events', signal: new AbortController().signal })
    ).rejects.toThrow()
  })

  it('still times out a JSON body after headers have arrived', async () => {
    const f = await fixture((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.write('{')
    })
    const http = createHttpTransport(parseClientConfig({ ...f.config, timeoutMs: 100 }))
    await expect(
      http.json({ kind: 'api', path: '/data', signal: new AbortController().signal })
    ).rejects.toThrow()
  })

  it('keeps a connected idle body alive and still honors caller cancellation', async () => {
    const f = await fixture((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.flushHeaders()
    })
    const http = createHttpTransport(parseClientConfig({ ...f.config, timeoutMs: 100 }))
    const controller = new AbortController()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const response = await http.open({ kind: 'api', path: '/events', signal: controller.signal })
      const body = response.text()
      let settled = false
      void body.then(
        () => {
          settled = true
        },
        () => {
          settled = true
        }
      )
      const aborted = expect(body).rejects.toThrow()
      await vi.advanceTimersByTimeAsync(500)
      expect(settled).toBe(false)
      controller.abort()
      await aborted
    } finally {
      controller.abort()
      vi.useRealTimers()
    }
  })
})
