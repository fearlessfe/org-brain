import { createServer } from 'node:http'
import { once } from 'node:events'
import { z } from 'zod'

const RequestSchema = z.object({
  team_id: z.string(),
  user_id: z.string(),
  agent_id: z.string(),
  session_id: z.string().optional(),
  limit: z.number().optional(),
  offset: z.number().optional(),
  query: z.string().optional(),
  orca_semantic_v1: z.boolean().optional(),
  orca_history_v1: z.boolean().optional(),
  messages: z.array(z.object({ role: z.literal('user'), content: z.string() })).optional(),
  message_ids: z.array(z.string()).optional()
})
type RequestBody = z.infer<typeof RequestSchema>
type Row = {
  id: string
  role: 'user'
  content: string
  team_id: string
  user_id: string
  agent_id: string
  session_id: string
}
type Fault =
  | { path: string; kind: 'disconnect' | 'delay' }
  | { path: string; kind: 'response'; status: number; body: unknown }

export async function startMemoryCoreTestServer(
  options: { semanticProtocol?: boolean; historyProtocol?: boolean } = {}
) {
  const rows: Row[] = []
  const historyRows: Row[] = []
  const calls: Array<{ path: string; body: RequestBody }> = []
  let nextId = 1
  let fault: Fault | undefined
  const server = createServer(async (request, response) => {
    if (request.headers.authorization !== 'Bearer fixture-key') {
      response.writeHead(401).end(JSON.stringify({ code: 401 }))
      return
    }
    if (request.url === '/health') {
      response.end(
        JSON.stringify({
          status: 'ok',
          version: '0.1.0',
          stores: { vectorStore: true, embeddingService: false }
        })
      )
      return
    }
    const isHistory = request.url?.startsWith('/v3/internal/orca-history/') === true
    if (isHistory && !options.historyProtocol) {
      response.writeHead(404).end()
      return
    }
    if (request.url === '/v3/internal/orca-history/capabilities') {
      response.end(
        JSON.stringify({
          code: 0,
          data: {
            protocol: 'orca-history-v1',
            isolation: 'separate-l0-store',
            semantic: 'orca-semantic-v1'
          }
        })
      )
      return
    }
    const chunks: Buffer[] = []
    for await (const chunk of request)
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    const parsed = RequestSchema.safeParse(JSON.parse(Buffer.concat(chunks).toString()))
    if (!parsed.success) {
      response.writeHead(400).end()
      return
    }
    const body = parsed.data
    const path = request.url ?? ''
    if (isHistory && (body.orca_history_v1 !== true || body.orca_semantic_v1 !== true)) {
      response.writeHead(400).end()
      return
    }
    const storage = isHistory ? historyRows : rows
    calls.push({ path, body })
    const scoped = storage.filter(
      (row) =>
        row.team_id === body.team_id &&
        row.user_id === body.user_id &&
        row.agent_id === body.agent_id &&
        (body.session_id === undefined || row.session_id === body.session_id)
    )
    let data: unknown
    if (path.endsWith('/add')) {
      const inserted = (body.messages ?? []).map((message): Row => ({
        ...message,
        id: `msg-${nextId++}`,
        team_id: body.team_id,
        user_id: body.user_id,
        agent_id: body.agent_id,
        session_id: body.session_id ?? ''
      }))
      storage.push(...inserted)
      data = {
        accepted_ids: inserted.map((row) => row.id),
        total_count: inserted.length,
        ...(options.semanticProtocol && body.orca_semantic_v1
          ? { orca_semantic_v1: { indexed_ids: inserted.map((row) => row.id) } }
          : {})
      }
    } else if (path.endsWith('/query')) {
      const messages = scoped.slice(body.offset ?? 0, (body.offset ?? 0) + (body.limit ?? 100))
      data = {
        messages,
        total: scoped.length,
        ...(options.semanticProtocol && body.orca_semantic_v1
          ? { orca_semantic_v1: { indexed_ids: messages.map((row) => row.id) } }
          : {})
      }
    } else if (path.endsWith('/search')) {
      data = {
        messages: scoped
          .filter((row) => row.content.includes(body.query ?? ''))
          .slice(0, body.limit ?? 100)
          .map(({ id, role, content }) => ({ id, role, content })),
        ...(options.semanticProtocol && body.orca_semantic_v1
          ? { orca_semantic_v1: { status: 'completed' } }
          : {})
      }
    } else if (path.endsWith('/delete')) {
      const target = new Set(
        scoped
          .filter((row) => row.session_id === body.session_id && body.message_ids?.includes(row.id))
          .map((row) => row.id)
      )
      for (let i = storage.length - 1; i >= 0; i--) {
        const row = storage[i]
        if (row && target.has(row.id)) storage.splice(i, 1)
      }
      data = { deleted_count: target.size }
    } else {
      response.writeHead(404).end()
      return
    }
    const activeFault = fault?.path === path ? fault : undefined
    if (activeFault) fault = undefined
    if (activeFault?.kind === 'disconnect') {
      response.destroy()
      return
    }
    if (activeFault?.kind === 'response') {
      response.writeHead(activeFault.status).end(JSON.stringify(activeFault.body))
      return
    }
    const send = () => response.end(JSON.stringify({ code: 0, data }))
    if (activeFault?.kind === 'delay') setTimeout(send, 100).unref()
    else send()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Expected loopback listener')
  return {
    url: `http://127.0.0.1:${address.port}`,
    rows,
    historyRows,
    calls,
    failNext(value: Fault) {
      fault = value
    },
    async close() {
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      )
    }
  }
}
