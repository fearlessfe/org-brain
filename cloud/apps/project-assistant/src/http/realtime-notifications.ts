import {
  API_PREFIX,
  ERROR_HTTP_STATUS,
  WatchProjectSchema
} from '@orca-cloud/project-assistant-contract'
import { Hono, type MiddlewareHandler } from 'hono'
import { z } from 'zod'
import type { AuthEnvironment } from './auth-boundary.js'
import type { ProjectNotifications } from '../project-notifications/project-changes.js'

const BodySchema = z.object({ after: z.number().int().nonnegative().safe() }).strict()

export function createRealtimeNotificationRoutes(options: {
  notifications: ProjectNotifications
  authBoundary: MiddlewareHandler<AuthEnvironment>
}) {
  const app = new Hono<AuthEnvironment>()
  const path = `${API_PREFIX}/projects/:projectId/changes`
  app.use(path, options.authBoundary)
  app.post(path, async (c) => {
    const body = BodySchema.safeParse(await c.req.json().catch(() => undefined))
    const input = body.success
      ? WatchProjectSchema.safeParse({ ...body.data, projectId: c.req.param('projectId') })
      : body
    if (!input.success)
      return c.json(
        { error: { code: 'invalid-input', message: 'Invalid request', retryable: false } },
        400
      )
    const result = await options.notifications.read({
      identity: c.get('identity'),
      input: input.data
    })
    return result.kind === 'ok'
      ? c.json(result.value)
      : c.json({ error: result.error }, ERROR_HTTP_STATUS[result.error.code])
  })
  return app
}
