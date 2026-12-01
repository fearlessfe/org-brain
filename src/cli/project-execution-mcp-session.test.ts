import { createServer } from 'node:http'
import { once } from 'node:events'
import { expect, it } from 'vitest'
import { openExecutionMcpSession, executionAgentEnv } from './project-execution-mcp-session'
import { executionMcpArgs } from './project-execution-agent'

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
