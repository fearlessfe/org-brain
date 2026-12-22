import { createServer } from 'node:http'
import { once } from 'node:events'
import { expect, it } from 'vitest'
import { openExecutionMcpSession, executionAgentEnv } from './project-execution-mcp-session'
import { executionMcpArgs } from './project-execution-agent'

it('requires each agent to read its own task successfully, even with the same run grant', async () => {
  let denied = true
  const upstream = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        result: {
          isError: denied,
          content: [{ type: 'text', text: denied ? 'Unavailable' : '{}' }]
        }
      })
    )
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  try {
    const address = upstream.address()
    if (!address || typeof address === 'string') {
      throw new Error('Missing loopback address')
    }
    const connection = { endpoint: `http://127.0.0.1:${address.port}/task`, token: 'b'.repeat(64) }
    const executor = await openExecutionMcpSession(connection)
    const reviewer = await openExecutionMcpSession(connection)
    const read = async (endpoint: string) => {
      const response = await fetch(endpoint, {
        method: 'POST',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'get_task_context' }
        })
      })
      expect(response.status).toBe(200)
      await response.text()
    }
    try {
      await read(reviewer.endpoint)
      denied = false
      await read(executor.endpoint)
      expect([...executor.toolsRead]).toEqual(['get_task_context'])
      expect(reviewer.toolsRead.size).toBe(0)
    } finally {
      reviewer.close()
      executor.close()
    }
  } finally {
    upstream.close()
    upstream.closeAllConnections()
  }
})

it('keeps the upstream bearer out of agent launches and limits the relay to its session', async () => {
  const token = 'a'.repeat(64)
  const upstream = createServer((req, res) => {
    res.writeHead(req.headers.authorization === `Bearer ${token}` ? 200 : 401).end()
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  try {
    const address = upstream.address()
    if (!address || typeof address === 'string') {
      throw new Error('Missing loopback address')
    }
    const session = await openExecutionMcpSession({
      endpoint: `http://127.0.0.1:${address.port}/fixed-task`,
      token
    })
    try {
      for (const agent of ['codex', 'claude']) {
        expect(executionMcpArgs(agent, session.endpoint).join(' ')).not.toContain(token)
      }
      expect(
        executionAgentEnv({
          ORCA_TASK_CONTEXT_TOKEN: token,
          Electron_Run_As_Node: '1',
          PATH: '/bin'
        })
      ).toEqual({ PATH: '/bin' })
      expect((await fetch(session.endpoint, { method: 'POST' })).status).toBe(200)
      expect((await fetch(new URL('/other', session.endpoint), { method: 'POST' })).status).toBe(
        403
      )
    } finally {
      session.close()
    }
    await expect(fetch(session.endpoint, { method: 'POST' })).rejects.toThrow()
  } finally {
    upstream.close()
    upstream.closeAllConnections()
  }
})
