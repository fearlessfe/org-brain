import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { afterEach } from 'vitest'
import { createProjectAssistantClient } from './project-assistant-client'
import type { CredentialStore, PendingAuth, StoredSession } from './client-protocol'

export const SUBJECT_A = '11111111-1111-4111-8111-111111111111'
export const SUBJECT_B = '22222222-2222-4222-8222-222222222222'
export const TURN_ID = '33333333-3333-4333-8333-333333333333'
export const ATTEMPT_ID = '44444444-4444-4444-8444-444444444444'
export function token(subject = SUBJECT_A, expires = 3600) {
  return {
    access_token: `access-${subject}`,
    refresh_token: `refresh-${subject}`,
    expires_in: expires,
    token_type: 'bearer',
    user: { id: subject, email: `${subject}@test.invalid`, is_anonymous: false }
  }
}
export function stored(subject = SUBJECT_A, expiresAt = Date.now() + 3600_000): StoredSession {
  return {
    accessToken: `access-${subject}`,
    refreshToken: `refresh-${subject}`,
    expiresAt,
    subject,
    email: `${subject}@test.invalid`
  }
}
export function memoryStore(initial: StoredSession | null = null): CredentialStore {
  let session = initial
  let pending: PendingAuth | null = null
  return {
    read: async () => session,
    async write(value) {
      session = value
    },
    async clear() {
      session = null
    },
    readPendingAuth: async () => pending,
    async writePendingAuth(flow) {
      pending = flow
    },
    async clearPendingAuth() {
      pending = null
    }
  }
}
export function json(response: ServerResponse, body: unknown, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(body))
}
export async function requestJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
}
const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})
export async function fixture(
  handler: (request: IncomingMessage, response: ServerResponse) => Promise<void> | void,
  store = memoryStore()
) {
  const server = createServer((request, response) => {
    void Promise.resolve(handler(request, response)).catch(() => {
      response.writeHead(500)
      response.end()
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected loopback port')
  }
  const origin = `http://127.0.0.1:${address.port}`
  const config = {
    apiUrl: origin,
    authUrl: `${origin}/auth/v1`,
    anonKey: 'anon-fixture',
    callbackUrl: 'orca://project-assistant/auth-callback',
    allowDevelopmentLoopback: true,
    timeoutMs: 2000
  }
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
  )
  const client = createProjectAssistantClient({ config, credentialStore: store })
  cleanups.push(client.dispose)
  return { client, config, store }
}
