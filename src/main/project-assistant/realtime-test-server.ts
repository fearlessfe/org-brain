import { createServer, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { WebSocketServer } from 'ws'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { parseClientConfig } from './client-config'
import { createHttpTransport } from './http-transport'
import { createSessionOwner } from './session-owner'
import { openPrivateProjectChannel } from './realtime-channel'
import { createProjectChangeWatcher } from './realtime-subscription'
import { json, memoryStore, requestJson, stored } from './client-test-fixture'
import { createProjectAssistantClient } from './project-assistant-client'

export const PROJECT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const FrameSchema = lazyZodSchema(() =>
  z.object({
    topic: z.string(),
    event: z.string(),
    ref: z.string(),
    payload: z.unknown()
  })
)
export async function realtimeFixture(input: {
  read(after: number, response: ServerResponse): void | Promise<void>
  rejectUpgrade?: boolean
  joinError?(attempt: number): string | undefined
}) {
  const cursors: number[] = []
  const joins: unknown[] = []
  const tokens: string[] = []
  const server = createServer((request, response) => {
    void (async () => {
      if (request.url === '/auth/v1/logout') {
        return json(response, {})
      }
      const body = z
        .object({ after: z.number() })
        .strict()
        .parse(await requestJson(request))
      cursors.push(body.after)
      tokens.push(request.headers.authorization ?? '')
      await input.read(body.after, response)
    })().catch(() =>
      json(
        response,
        { error: { code: 'service-unavailable', message: 'Fixture failed', retryable: true } },
        500
      )
    )
  })
  const ws = new WebSocketServer({
    server,
    verifyClient: (_info, done) => (input.rejectUpgrade ? done(false, 401) : done(true))
  })
  ws.on('connection', (socket) => {
    socket.on('message', (data) => {
      const frame = FrameSchema.parse(JSON.parse(data.toString()))
      if (frame.event === 'phx_join') {
        joins.push(frame.payload)
        const reason = input.joinError?.(joins.length)
        socket.send(
          JSON.stringify({
            topic: frame.topic,
            event: 'phx_reply',
            ref: frame.ref,
            payload: reason
              ? { status: 'error', response: { reason } }
              : { status: 'ok', response: {} }
          })
        )
      } else if (frame.event === 'heartbeat') {
        socket.send(
          JSON.stringify({
            topic: 'phoenix',
            event: 'phx_reply',
            ref: frame.ref,
            payload: { status: 'ok' }
          })
        )
      }
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Missing fixture address')
  }
  const origin = `http://127.0.0.1:${address.port}`
  const config = parseClientConfig({
    apiUrl: origin,
    authUrl: `${origin}/auth/v1`,
    realtimeUrl: `${origin}/realtime/v1`,
    anonKey: 'anon-fixture',
    callbackUrl: 'orca://project-assistant/auth-callback',
    allowDevelopmentLoopback: true,
    timeoutMs: 1000
  })
  const store = memoryStore(stored())
  const http = createHttpTransport(config)
  const owner = createSessionOwner(store, http)
  const client = createProjectAssistantClient({ config, credentialStore: store })
  return {
    cursors,
    joins,
    tokens,
    config,
    owner,
    client,
    watch: createProjectChangeWatcher({
      config,
      owner,
      http,
      openChannel: openPrivateProjectChannel,
      pollIntervalMs: 20
    }),
    activeSockets: () => ws.clients.size,
    hint(sequence: number, projectId = PROJECT_ID) {
      for (const socket of ws.clients) {
        socket.send(
          JSON.stringify({
            topic: `realtime:project-assistant:project:${PROJECT_ID}`,
            event: 'broadcast',
            payload: {
              type: 'broadcast',
              event: 'project-change',
              payload: { projectId, sequence, kind: 'context' }
            }
          })
        )
      }
    },
    disconnect() {
      for (const socket of ws.clients) {
        socket.terminate()
      }
    },
    async close() {
      owner.dispose()
      client.dispose()
      for (const socket of ws.clients) {
        socket.terminate()
      }
      await new Promise<void>((resolve) => ws.close(() => resolve()))
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}
