import { Hono, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import {
  API_PREFIX,
  ERROR_HTTP_STATUS,
  OfficialMemoryCommandSchema,
  OfficialMemoryStatusInputSchema
} from '@orca-cloud/project-assistant-contract'
import type { AuthEnvironment } from '../http/auth-boundary.js'
import type { OfficialMemoryControl } from './control.js'

export function createOfficialMemoryControlRoutes(options: {
  control: OfficialMemoryControl
  authBoundary: MiddlewareHandler<AuthEnvironment>
}) {
  const app = new Hono<AuthEnvironment>()
  app.use(`${API_PREFIX}/operations/configureOfficialMemory`, bodyLimit({ maxSize: 600_000 }))
  app.post(`${API_PREFIX}/operations/getOfficialMemoryStatus`, options.authBoundary, async (c) => {
    const parsed = OfficialMemoryStatusInputSchema.safeParse(await c.req.json())
    if (!parsed.success) {
      return c.json(
        {
          error: {
            code: 'invalid-input',
            message: 'Invalid memory status request',
            retryable: false
          }
        },
        400
      )
    }
    const result = await options.control.status({
      identity: c.get('identity'),
      projectId: parsed.data.projectId
    })
    return result.kind === 'ok'
      ? c.json(result.value)
      : c.json({ error: result.error }, ERROR_HTTP_STATUS[result.error.code])
  })
  app.post(`${API_PREFIX}/operations/configureOfficialMemory`, options.authBoundary, async (c) => {
    const parsed = OfficialMemoryCommandSchema.safeParse(await c.req.json())
    if (!parsed.success) {
      return c.json(
        {
          error: {
            code: 'invalid-input',
            message: 'Invalid memory configuration request',
            retryable: false
          }
        },
        400
      )
    }
    const result = await options.control.command({
      identity: c.get('identity'),
      command: parsed.data,
      signal: c.req.raw.signal
    })
    return result.kind === 'ok'
      ? c.json(result.value)
      : c.json({ error: result.error }, ERROR_HTTP_STATUS[result.error.code])
  })
  return app
}
