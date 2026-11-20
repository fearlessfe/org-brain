import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { z } from 'zod'

const Row = z.record(z.unknown())
const field = (row: Record<string, unknown>, key: string) => z.string().parse(row[key])

export async function createOfficialMemoryHttpFixture() {
  const app = new Hono()
  const users = new Map<string, Record<string, unknown>>()
  const keys = new Map<string, string>()
  const teams = new Map<string, Record<string, unknown>>()
  const agents = new Map<string, Record<string, unknown>>()
  const tasks = new Map<string, Record<string, unknown>>()
  const calls: Array<{ path: string; body: Record<string, unknown> }> = []
  let available = true
  app.get('/health', (c) =>
    c.json({
      status: 'ok',
      stores: { vectorStore: true, embeddingService: true, ftsAvailable: true },
      services: { stateBackend: 'connected', pipelineWorker: {}, timerScanner: {} }
    })
  )
  app.post('/v3/*', async (c) => {
    if (!available) return c.json({ error: 'Fixture memory unavailable' }, 503)
    const body = Row.parse(await c.req.json())
    const path = c.req.path
    calls.push({ path, body })
    let data: unknown
    if (path === '/v3/meta/user/list') {
      const ids = z.array(z.string()).parse(body.user_ids)
      const items = [...users.values()].filter((row) => ids.includes(field(row, 'user_id')))
      data = { items, total: items.length }
    } else if (path === '/v3/meta/user/create') {
      const id = field(body, 'user_id')
      const key = randomUUID()
      data = { ...body, default_user_key: key }
      users.set(id, Row.parse(data))
      keys.set(key, id)
    } else if (path === '/v3/meta/user-key/create') {
      const key = randomUUID()
      keys.set(key, field(body, 'user_id'))
      data = { key_value: key }
    } else if (path === '/v3/meta/auth/verify') {
      const userId = keys.get(field(body, 'user_key'))
      data = userId ? { valid: true, user: { user_id: userId } } : { valid: false }
    } else if (/^\/v3\/meta\/(team|agent|task)\/(list|create|update)$/.test(path)) {
      const entity = path.split('/')[3]
      const store = entity === 'team' ? teams : entity === 'agent' ? agents : tasks
      const idField = `${entity}_id`
      if (path.endsWith('/create')) {
        if (
          entity === 'team' &&
          keys.get(c.req.header('x-tdai-user-key') ?? '') !== body.owner_user_id
        )
          return c.json({ code: 403, data: null }, 403)
        const id = `${entity}-${randomUUID()}`
        data = { ...body, [idField]: id }
        store.set(id, Row.parse(data))
      } else if (path.endsWith('/update')) {
        const id = field(body, idField)
        data = { ...store.get(id), ...body }
        store.set(id, Row.parse(data))
      } else {
        const items = [...store.values()].filter((row) =>
          Object.entries(body).every(
            ([key, value]) => ['limit', 'offset', 'user_id'].includes(key) || row[key] === value
          )
        )
        data = { items, total: items.length }
      }
    } else if (path === '/v3/meta/team-member/add') {
      if (keys.get(c.req.header('x-tdai-user-key') ?? '') === body.user_id)
        return c.json({ code: 403, data: null }, 403)
      data = body
    } else {
      throw new Error(`Unexpected official fixture operation: ${path}`)
    }
    return c.json({ code: 0, data: data ?? null })
  })
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing memory listener')
  return {
    url: `http://127.0.0.1:${address.port}`,
    calls,
    setAvailable(value: boolean) {
      available = value
    },
    async close() {
      if ('closeAllConnections' in server) server.closeAllConnections()
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      )
    }
  }
}

// Protocol test double; live acceptance uses the unmodified published Proxy image.
export async function createOfficialProxyHttpFixture(options: {
  coreUrl: string
  transport: typeof fetch
}) {
  const app = new Hono()
  const calls: Array<{ path: string; headers: Record<string, string> }> = []
  let searchResults: unknown = []
  app.post('/memory-bridge/v3/conversation/search', async (c) => {
    if (
      !c.req.header('x-api-key') ||
      !c.req.header('x-conversation-id') ||
      !c.req.header('x-tdai-service-id')
    )
      return c.body(null, 401)
    return c.json({ code: 0, data: searchResults })
  })
  app.post('/claude-code/default/v1/messages/*', forward)
  app.post('/claude-code/default/v1/messages', forward)
  async function forward(c: import('hono').Context) {
    const headers: Record<string, string> = {}
    c.req.raw.headers.forEach((value, key) => {
      headers[key] = value
    })
    for (const name of ['x-api-key', 'x-conversation-id', 'x-team-id', 'x-agent-id', 'x-task-id']) {
      if (!headers[name]) return c.json({ error: 'Missing stock Proxy identity' }, 400)
    }
    const verified = await fetch(`${options.coreUrl}/v3/meta/auth/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ user_key: headers['x-api-key'] })
    })
    if (
      !z.object({ data: z.object({ valid: z.literal(true) }) }).safeParse(await verified.json())
        .success
    )
      return c.json({ error: 'Invalid user key' }, 401)
    calls.push({ path: c.req.path, headers })
    return options.transport(
      `https://model.fixture.invalid/v1${c.req.path.endsWith('/count_tokens') ? '/messages/count_tokens' : '/messages'}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: await c.req.text(),
        signal: c.req.raw.signal
      }
    )
  }
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing proxy listener')
  return {
    url: `http://127.0.0.1:${address.port}`,
    calls,
    setSearchResults(value: unknown) {
      searchResults = value
    },
    async close() {
      if ('closeAllConnections' in server) server.closeAllConnections()
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      )
    }
  }
}
