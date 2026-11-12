import { setTimeout as delay } from 'node:timers/promises'
import { describe, expect, it } from 'vitest'
import { fixture } from './client-test-fixture'
import { createHttpTransport } from './http-transport'
import { parseClientConfig } from './client-config'

describe('project assistant HTTP deadlines', () => {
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
    try {
      await delay(500)
      expect(settled).toBe(false)
    } finally {
      controller.abort()
      await aborted
    }
  })
})
