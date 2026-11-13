import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomBytes, randomUUID } from 'node:crypto'
import { SignJWT } from 'jose'
import { z } from 'zod'
import {
  ContextVersionSchema,
  MessageSchema,
  type ContextVersion,
  type Message
} from '@orca-cloud/project-assistant-contract'
import type { Extraction } from '../src/ports/model.js'
import { API_PREFIX } from '@orca-cloud/project-assistant-contract'
import { startServer } from '../src/server.js'
import { loadConfig } from '../src/config.js'
import { createTestDatabase } from './project-database.js'
import { MODEL, modelEvents } from '../src/conversation-agent/model-fixture.test-support.js'
import { startMemoryCoreTestServer } from '../src/project-memory/memory-core-test-server.js'

export const fixtureIssuer = 'http://localhost/auth/v1'
export function fixtureEnvironment(databaseUrl: string, secret: string) {
  return {
    PROJECT_ASSISTANT_DATABASE_URL: databaseUrl,
    PROJECT_ASSISTANT_AUTH_ISSUER: fixtureIssuer,
    PROJECT_ASSISTANT_AUTH_AUDIENCE: 'authenticated',
    PROJECT_ASSISTANT_AUTH_JWT_SECRET: secret
  }
}
export async function fixtureToken(secret: string, subject: string) {
  return new SignJWT({ role: 'authenticated', is_anonymous: false, session_id: randomUUID() })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(subject)
    .setIssuer(fixtureIssuer)
    .setAudience('authenticated')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(secret))
}

export async function createBackendHttpFixture(options: { semanticProtocol?: boolean } = {}) {
  const database = await createTestDatabase()
  const memory = await startMemoryCoreTestServer(options)
  const requests: Array<{ path: string; body: unknown }> = []
  const broadcasts: unknown[] = []
  let extract: (input: {
    context: ContextVersion
    newMessage: Message
  }) => Extraction | Promise<Extraction> = () => ({ kind: 'none', mode: { kind: 'chat' } })
  let workerFailed = false
  let mode: 'complete' | 'length' | 'hang' = 'complete'
  const upstream = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request)
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString())
    const path = request.url ?? ''
    if (path === '/api/broadcast') {
      broadcasts.push(body)
      response.end('{}')
    } else {
      requests.push({ path, body })
      if (path.endsWith('/count_tokens')) response.end(JSON.stringify({ input_tokens: 40 }))
      else if (
        z
          .object({ output_config: z.unknown() })
          .refine((value) => value.output_config !== undefined)
          .safeParse(body).success
      ) {
        const parsed = z
          .object({
            messages: z.array(z.object({ content: z.array(z.object({ text: z.string() })) }))
          })
          .parse(body)
        const fragment = parsed.messages[0]?.content[0]?.text
        if (!fragment) throw new Error('Missing extraction input')
        const source = z
          .object({ context: ContextVersionSchema, newMessage: MessageSchema })
          .parse(JSON.parse(fragment))
        const result = await extract(source)
        response.setHeader('Content-Type', 'application/json')
        response.end(
          JSON.stringify({
            id: 'msg_extraction_fixture',
            type: 'message',
            role: 'assistant',
            model: MODEL,
            content: [{ type: 'text', text: JSON.stringify({ result }) }],
            stop_reason: 'end_turn',
            stop_sequence: null,
            usage: { input_tokens: 12, output_tokens: 2 }
          })
        )
      } else if (mode === 'hang') {
        response.writeHead(200, { 'Content-Type': 'text/event-stream' })
        response.flushHeaders()
      } else {
        const text =
          '# Project plan\n\nUse the confirmed web scope.\n\n## Steps\nBuild the web prototype.'
        const events = modelEvents(text, mode === 'length' ? 'max_tokens' : 'end_turn')
        response.writeHead(200, { 'Content-Type': 'text/event-stream' })
        response.end(
          events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
        )
      }
    }
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const address = upstream.address()
  if (!address || typeof address === 'string') throw new Error('Expected fixture listener')
  const upstreamUrl = `http://127.0.0.1:${address.port}`
  const secret = randomBytes(32).toString('hex'),
    subject = randomUUID()
  const environment = {
    ...fixtureEnvironment(database.runtimeUrl, secret),
    PROJECT_ASSISTANT_ANTHROPIC_API_KEY: 'fixture-key',
    PROJECT_ASSISTANT_MODEL: MODEL,
    PROJECT_ASSISTANT_ANTHROPIC_BASE_URL: 'https://model.fixture.invalid/v1',
    PROJECT_ASSISTANT_MEMORY_URL: memory.url,
    PROJECT_ASSISTANT_MEMORY_API_KEY: 'fixture-key',
    PROJECT_ASSISTANT_MEMORY_SERVICE_ID: 'composition-fixture',
    ...(options.semanticProtocol
      ? { PROJECT_ASSISTANT_MEMORY_SEMANTIC_PROTOCOL: 'orca-semantic-v1' }
      : {}),
    PROJECT_ASSISTANT_REALTIME_PUBLISH_URL: `${upstreamUrl}/api/broadcast`,
    PROJECT_ASSISTANT_REALTIME_SERVICE_ROLE_KEY: 'fixture-publisher-key',
    PROJECT_ASSISTANT_REALTIME_ALLOW_INSECURE_HTTP: 'true'
  }
  let service: Awaited<ReturnType<typeof startServer>> | undefined
  try {
    await database.migrate()
    service = await startServer(
      { ...loadConfig(environment), port: 0 },
      {
        onWorkerFailure: () => {
          workerFailed = true
        },
        modelTransport: (url, init) =>
          fetch(new URL(new URL(String(url)).pathname, upstreamUrl), init)
      }
    )
    const serverAddress = service.server.address()
    if (!serverAddress || typeof serverAddress === 'string')
      throw new Error('Expected service listener')
    const base = `http://127.0.0.1:${serverAddress.port}`
    const token = await fixtureToken(secret, subject)
    return {
      database,
      service,
      didWorkerFail: () => workerFailed,
      memory,
      requests,
      broadcasts,
      base,
      token,
      subject,
      secret,
      environment,
      setExtraction(value: typeof extract) {
        extract = value
      },
      setModelMode(value: typeof mode) {
        mode = value
      },
      async call(operation: string, input: unknown, accessToken = token) {
        const response = await fetch(`${base}${API_PREFIX}/operations/${operation}`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(input)
        })
        const body: unknown = await response.json()
        return { status: response.status, body }
      },
      async close() {
        await service?.stop()
        upstream.closeAllConnections()
        await new Promise<void>((resolve, reject) =>
          upstream.close((error) => (error ? reject(error) : resolve()))
        )
        await memory.close()
        await database.close()
      }
    }
  } catch (error) {
    await service?.stop()
    upstream.closeAllConnections()
    await new Promise<void>((resolve) => upstream.close(() => resolve()))
    await memory.close()
    await database.close()
    throw error
  }
}
