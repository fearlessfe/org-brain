import { API_PREFIX, ERROR_HTTP_STATUS } from '@orca-cloud/project-assistant-contract'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { createProjectExecution } from '../project-domain/project-execution.js'
export function executionHostRoutes(domain: ReturnType<typeof createProjectExecution>) {
  const app = new Hono()
  app.post(API_PREFIX + '/execution-host', bodyLimit({ maxSize: 300_000 }), async (c) => {
    c.header('Cache-Control', 'no-store')
    const token = /^Bearer ([a-f0-9]{64})$/.exec(c.req.header('Authorization') ?? '')?.[1]
    if (!token) return c.body(null, 401)
    const response = await domain.host(token, await c.req.json().catch(() => null))
    if (response.kind === 'error')
      return c.json({ error: response.error }, ERROR_HTTP_STATUS[response.error.code])
    return c.json(response.value)
  })
  return app
}
