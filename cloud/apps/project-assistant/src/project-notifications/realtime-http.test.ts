import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { afterEach, expect, it } from 'vitest'
import { requestRealtimePublication } from './realtime-http.js'

const servers: Server[] = []
async function listen(server: Server) {
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing HTTP test address')
  return `http://127.0.0.1:${address.port}`
}
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(async (server) => {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    })
  )
})
const options = () => ({
  method: 'POST' as const,
  redirect: 'error' as const,
  headers: {
    Host: 'realtime-dev',
    'content-type': 'application/json',
    Authorization: 'Bearer test-only'
  },
  body: JSON.stringify({ messages: [] }),
  signal: AbortSignal.timeout(5000)
})

it('preserves the tenant Host and publishes the exact JSON body over HTTP', async () => {
  let received: unknown
  const url = await listen(
    createServer(async (request, response) => {
      const chunks: Buffer[] = []
      for await (const chunk of request)
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      received = {
        host: request.headers.host,
        authorization: request.headers.authorization,
        body: Buffer.concat(chunks).toString()
      }
      response.writeHead(202).end('accepted')
    })
  )
  const input = options()
  const response = await requestRealtimePublication(url, input)
  await response.body.cancel()
  expect(response.ok).toBe(true)
  expect(received).toEqual({
    host: 'realtime-dev',
    authorization: 'Bearer test-only',
    body: input.body
  })
})

it('does not forward credentials or publication data to a redirect', async () => {
  let redirected = false
  const destination = await listen(
    createServer((_request, response) => {
      redirected = true
      response.end()
    })
  )
  const url = await listen(
    createServer((_request, response) => response.writeHead(307, { location: destination }).end())
  )
  const response = await requestRealtimePublication(url, options())
  await response.body.cancel()
  expect(response.ok).toBe(false)
  expect(redirected).toBe(false)
})

it('aborts a pending publication when its deadline or owner is cancelled', async () => {
  const server = createServer(() => {})
  const url = await listen(server)
  const controller = new AbortController()
  const arrived = once(server, 'request')
  const result = requestRealtimePublication(url, { ...options(), signal: controller.signal })
  const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' })
  await arrived
  controller.abort()
  await rejected
})
