import { API_PREFIX, ERROR_HTTP_STATUS, type ApiError } from '@orca-cloud/project-assistant-contract'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import type { ContextCommand } from '../project-domain/execution-context.js'
import type { Result } from '@orca-cloud/project-assistant-contract'

const REVOCATION_CODES = new Set<ApiError['code']>([
  'host-revoked',
  'room-access-revoked',
  'run-revoked',
  'forbidden',
  'project-archived'
])

const envelope = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.number().int(), z.string()]).optional(),
  method: z.string(),
  params: z.record(z.unknown()).optional()
})
const catalog = [
  {
    name: 'get_task_context',
    description: 'Read the assigned instructions and context fixed for this run.',
    properties: {},
    required: []
  },
  {
    name: 'search_project_context',
    description:
      'Search authorized project entries and original discussion, including attributable TencentDB recall.',
    properties: { query: { type: 'string', minLength: 1, maxLength: 2048 } },
    required: ['query']
  },
  {
    name: 'read_context_source',
    description: 'Open a returned ref. Pass nextOffset to continue reading.',
    properties: { ref: { type: 'string' }, offset: { type: 'integer', minimum: 0 } },
    required: ['ref']
  }
]
const call = z.discriminatedUnion('name', [
  z.object({ name: z.literal('get_task_context'), arguments: z.object({}).strict().optional() }),
  z.object({
    name: z.literal('search_project_context'),
    arguments: z.object({ query: z.string().trim().min(1).max(2048) }).strict()
  }),
  z.object({
    name: z.literal('read_context_source'),
    arguments: z
      .object({
        ref: z.string().max(64),
        offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0)
      })
      .strict()
  })
])

export function executionContextMcp(
  domain: {
    authorize(token: string): Promise<Result<unknown>>
    call(token: string, command: ContextCommand, signal: AbortSignal): Promise<Result<unknown>>
  },
  suffix = '/execution-context/mcp'
) {
  const app = new Hono()
  const path = API_PREFIX + suffix
  app.all(path, bodyLimit({ maxSize: 16384 }), async (c) => {
    c.header('Cache-Control', 'no-store')
    if (c.req.header('origin') && c.req.header('origin') !== new URL(c.req.url).origin)
      return c.body(null, 403)
    if (c.req.method !== 'POST') {
      c.header('Allow', 'POST')
      return c.body(null, 405)
    }
    const token = /^Bearer ([a-f0-9]{64})$/.exec(c.req.header('Authorization') ?? '')?.[1]
    if (!token) return c.body(null, 401)
    const parsed = envelope.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success)
      return c.json(
        { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } },
        400
      )
    const { id, method, params } = parsed.data
    const error = (code: number, message: string) =>
      c.json({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })
    const result = (value: unknown) => c.json({ jsonrpc: '2.0', id: id ?? null, result: value })
    const denied = () => {
      c.header('WWW-Authenticate', 'Bearer')
      return c.body(null, 401)
    }
    if (method === 'tools/call' && id !== undefined) {
      const tool = call.safeParse(params)
      if (!tool.success) return error(-32602, 'Unknown tool or invalid arguments')
      const response = await domain.call(token, tool.data, c.req.raw.signal)
      if (response.kind === 'error') {
        if (REVOCATION_CODES.has(response.error.code))
          return c.json({ error: response.error }, ERROR_HTTP_STATUS[response.error.code])
        if (response.error.code === 'not-found') {
          const auth = await domain.authorize(token)
          if (auth.kind === 'error') {
            if (REVOCATION_CODES.has(auth.error.code))
              return c.json({ error: auth.error }, ERROR_HTTP_STATUS[auth.error.code])
            return denied()
          }
          return result({ isError: true, content: [{ type: 'text', text: 'Source unavailable' }] })
        }
        return result({
          isError: true,
          content: [{ type: 'text', text: 'Execution context unavailable' }]
        })
      }
      return result({ content: [{ type: 'text', text: JSON.stringify(response.value) }] })
    }
    const auth = await domain.authorize(token)
    if (auth.kind === 'error') {
      if (REVOCATION_CODES.has(auth.error.code))
        return c.json({ error: auth.error }, ERROR_HTTP_STATUS[auth.error.code])
      return auth.error.code === 'not-found' ? denied() : c.body(null, 503)
    }
    if (id === undefined && method.startsWith('notifications/')) return c.body(null, 202)
    if (id === undefined) return error(-32600, 'Missing request ID')
    if (method === 'initialize') {
      const supported = ['2025-11-25', '2025-06-18', '2025-03-26']
      const version = params?.protocolVersion
      return result({
        protocolVersion:
          typeof version === 'string' && supported.includes(version) ? version : supported[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'orca-task-context', version: '1' },
        instructions: 'Start with get_task_context. Use returned source refs for evidence.'
      })
    }
    if (method === 'ping') return result({})
    if (method === 'tools/list')
      return result({
        tools: catalog.map(({ name, description, properties, required }) => ({
          name,
          description,
          inputSchema: { type: 'object', properties, required, additionalProperties: false },
          annotations: { readOnlyHint: true }
        }))
      })
    return error(-32601, 'Unknown method')
  })
  return app
}
