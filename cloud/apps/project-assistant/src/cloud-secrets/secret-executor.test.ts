import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { afterEach, expect, it } from 'vitest'
import { createCloudSecretExecutor } from './secret-executor.js'

const servers: Server[] = []
const key = 'test-only-broker-key-with-at-least-32-bytes'
const canary = 'executor-private-value-must-not-return'
async function listen(server: Server) {
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing test address')
  return `http://127.0.0.1:${address.port}`
}
function execution(signal = new AbortController().signal) {
  return {
    operationId: '10000000-0000-4000-8000-000000000001',
    subject: '20000000-0000-4000-8000-000000000002',
    credentialName: 'smtp-password',
    command: {
      program: '/usr/local/bin/node',
      argv: ['-e', 'process.exit(0)'],
      cwd: '/work',
      delivery: { kind: 'stdin' as const }
    },
    value: new TextEncoder().encode(canary),
    signal
  }
}
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(async (server) => {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    })
  )
})

it('sends bytes only to the authenticated loopback broker and returns a status', async () => {
  let receivedBody = ''
  let authorization: string | undefined
  const url = await listen(
    createServer(async (request, response) => {
      authorization = request.headers.authorization
      for await (const chunk of request) receivedBody += String(chunk)
      response.setHeader('Content-Type', 'application/json')
      response.end(
        JSON.stringify({ protocol: 'orca-cloud-secret-executor-v1', status: 'succeeded' })
      )
    })
  )
  const input = execution()
  const result = await createCloudSecretExecutor({ url, key }).execute(input)
  expect(result).toBe('succeeded')
  expect(authorization).toBe(`Bearer ${key}`)
  expect(JSON.parse(receivedBody)).toEqual({
    protocol: 'orca-cloud-secret-executor-v1',
    operationId: input.operationId,
    subject: input.subject,
    credentialName: input.credentialName,
    command: input.command,
    valueBase64: Buffer.from(canary).toString('base64')
  })
  expect(JSON.stringify(result)).not.toContain(canary)
  expect(input.value).toEqual(new TextEncoder().encode(canary))
})

it('rejects remote, redirected and credential-bearing configuration without echoing it', async () => {
  for (const url of [
    'https://127.0.0.1',
    'http://localhost',
    'http://192.168.0.1',
    `http://user:${canary}@127.0.0.1`,
    `http://127.0.0.1/?token=${canary}`,
    `http://127.0.0.1/#${canary}`
  ]) {
    expect(() => createCloudSecretExecutor({ url, key })).toThrowError(/private loopback endpoint/)
    try {
      createCloudSecretExecutor({ url, key })
    } catch (error) {
      expect(String(error)).not.toContain(canary)
    }
  }
  let destinationCalled = false
  const destination = await listen(
    createServer((_request, response) => {
      destinationCalled = true
      response.end()
    })
  )
  const source = await listen(
    createServer((_request, response) => response.writeHead(307, { location: destination }).end())
  )
  expect(await createCloudSecretExecutor({ url: source, key }).execute(execution())).toBe(
    'unverifiable'
  )
  expect(destinationCalled).toBe(false)
})

it('never retries an execution after cancellation or a lost response', async () => {
  let calls = 0
  const server = createServer(() => calls++)
  const url = await listen(server)
  const arrived = once(server, 'request')
  const controller = new AbortController()
  const result = createCloudSecretExecutor({ url, key }).execute(execution(controller.signal))
  await arrived
  controller.abort()
  expect(await result).toBe('unverifiable')
  expect(calls).toBe(1)
  expect(await createCloudSecretExecutor({ url, key }).execute(execution(controller.signal))).toBe(
    'unavailable'
  )
  expect(calls).toBe(1)
})

it('does not return oversized responses, unexpected fields or broker error details', async () => {
  for (const body of [
    JSON.stringify({
      protocol: 'orca-cloud-secret-executor-v1',
      status: 'succeeded',
      value: canary
    }),
    JSON.stringify({ error: canary }),
    'x'.repeat(2048)
  ]) {
    const executor = createCloudSecretExecutor({
      url: 'http://127.0.0.1:4325',
      key,
      transport: async () => new Response(body)
    })
    expect(await executor.execute(execution())).toBe('unverifiable')
  }
})

it('reads project data only from the dedicated endpoint and rejects old status-only replies', async () => {
  const result = { status: 'listed', projects: [], more: false }
  const protocol = 'orca-cloud-secret-executor-v1'
  const inputs = [
    { protocol, status: 'succeeded', result },
    { protocol, status: 'succeeded' },
    { protocol, status: 'succeeded', result: { ...result, stdout: canary } }
  ]
  const executor = createCloudSecretExecutor({
    url: 'http://127.0.0.1:4325',
    key,
    transport: async (url) => {
      expect(String(url)).toBe('http://127.0.0.1:4325/gitlab-projects')
      return Response.json(inputs.shift())
    }
  })
  expect(await executor.projects?.(execution())).toEqual(result)
  expect(await executor.projects?.(execution())).toBeUndefined()
  expect(await executor.projects?.(execution())).toBeUndefined()
})
