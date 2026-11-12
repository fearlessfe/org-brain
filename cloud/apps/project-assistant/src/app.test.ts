import { once } from 'node:events'
import { afterEach, describe, expect, it } from 'vitest'
import {
  API_PREFIX,
  ApiErrorSchema,
  CapabilitiesSchema
} from '@orca-cloud/project-assistant-contract'
import { createApp } from './app.js'
import { loadConfig } from './config.js'
import { startServer } from './server.js'

describe('service skeleton', () => {
  it('reports liveness without dependency readiness or secrets', async () => {
    const response = await createApp().request('/healthz')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      status: 'ok',
      service: 'project-assistant',
      contractVersion: 1
    })
  })
  it('advertises only verified capabilities and exposes no business routes', async () => {
    const app = createApp()
    const response = await app.request(`${API_PREFIX}/capabilities`)
    const capabilities = CapabilitiesSchema.parse(await response.json())
    expect(capabilities.model.kind).toBe('unverified')
    expect(capabilities.semanticRecall.kind).toBe('unverified')
    const missing = await app.request(`${API_PREFIX}/projects`, { method: 'POST' })
    expect(missing.status).toBe(404)
    const body = await missing.json()
    expect(ApiErrorSchema.parse(body.error).code).toBe('not-found')
  })
  it('validates bind configuration without including supplied values in errors', () => {
    expect(loadConfig({})).toEqual({ host: '127.0.0.1', port: 4319 })
    for (const port of ['0', '-1', '65536', '1.5', '', 'secret-token']) {
      expect(() => loadConfig({ PROJECT_ASSISTANT_PORT: port })).toThrow('PROJECT_ASSISTANT_PORT')
    }
    expect(() => loadConfig({ PROJECT_ASSISTANT_HOST: 'secret-token' })).not.toThrow('secret-token')
    expect(loadConfig({ PROJECT_ASSISTANT_PORT: '4320' }).port).toBe(4320)
  })
})

describe('Node HTTP listener', () => {
  const servers: ReturnType<typeof startServer>[] = []
  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        (server) =>
          new Promise<void>((resolve, reject) => {
            server.close((error) => (error ? reject(error) : resolve()))
            server.closeAllConnections()
          })
      )
    )
  })
  it('serves health over an actual loopback socket', async () => {
    const server = startServer({ host: '127.0.0.1', port: 0 })
    servers.push(server)
    await once(server, 'listening')
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('Expected TCP listener')
    const response = await fetch(`http://127.0.0.1:${address.port}/healthz`)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ service: 'project-assistant' })
  })
})
