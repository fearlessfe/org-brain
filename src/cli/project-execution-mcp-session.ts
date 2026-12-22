import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { TaskConnection } from './project-execution-agent'

/** Only this process holds the upstream bearer. Its loopback capability expires when the agent exits. */
export async function openExecutionMcpSession(connection: TaskConnection) {
  const path = `/${randomBytes(32).toString('hex')}`
  const toolsRead = new Set<string>()
  const closed = new AbortController()
  const server = createServer((req, res) => {
    const respond = async () => {
      if (
        req.url !== path ||
        (req.headers.origin && req.headers.origin !== address.origin) ||
        req.headers.host !== address.host
      ) {
        res.writeHead(403).end()
        return
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { Allow: 'POST' }).end()
        return
      }
      const chunks: Buffer[] = []
      let bytes = 0
      for await (const chunk of req) {
        const buffer = Buffer.from(chunk)
        bytes += buffer.length
        if (bytes > 16_384) {
          res.writeHead(413).end()
          return
        }
        chunks.push(buffer)
      }
      const body = Buffer.concat(chunks)
      const reply = await fetch(connection.endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.any([closed.signal, AbortSignal.timeout(30_000)]),
        headers: {
          Authorization: `Bearer ${connection.token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream'
        },
        body
      })
      const payload = Buffer.from(await reply.arrayBuffer())
      if (
        reply.ok &&
        payload.length &&
        reply.headers.get('content-type')?.includes('application/json')
      ) {
        const request = JSON.parse(body.toString('utf8'))
        if (
          request?.method === 'tools/call' &&
          ['get_task_context', 'search_project_context', 'read_context_source'].includes(
            request.params?.name
          )
        ) {
          const result = JSON.parse(payload.toString('utf8'))?.result
          if (result?.content?.[0]?.type === 'text' && result.content[0].text && !result.isError) {
            toolsRead.add(request.params.name)
          }
        }
      }
      res
        .writeHead(reply.status, {
          'Content-Type': reply.headers.get('content-type') ?? 'application/json',
          'Cache-Control': 'no-store'
        })
        .end(payload)
    }
    void respond().catch(() => res.writeHead(502).end())
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const listening = server.address()
  if (!listening || typeof listening === 'string') {
    server.close()
    throw new Error('Could not open the task MCP session.')
  }
  const address = new URL(`http://127.0.0.1:${listening.port}${path}`)
  return {
    endpoint: address.href,
    toolsRead,
    close() {
      closed.abort()
      server.close()
      server.closeAllConnections()
    }
  }
}

export function executionAgentEnv(source: NodeJS.ProcessEnv = process.env) {
  const env = { ...source }
  for (const name of Object.keys(env)) {
    const key = name.toUpperCase()
    if (key === 'ORCA_TASK_CONTEXT_TOKEN' || key === 'ELECTRON_RUN_AS_NODE') {
      delete env[name]
    }
  }
  return env
}
