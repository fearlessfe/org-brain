import {
  API_PREFIX,
  ERROR_HTTP_STATUS,
  type Identity,
  type OperationSchemas,
  type Result
} from '@orca-cloud/project-assistant-contract'
import { Hono, type MiddlewareHandler } from 'hono'
import type { ZodType } from 'zod'
import type { AuthEnvironment } from './auth-boundary.js'

export function authenticatedOperationRoutes(authBoundary: MiddlewareHandler<AuthEnvironment>) {
  const app = new Hono<AuthEnvironment>()
  function route<Input, Output>(
    operation: keyof typeof OperationSchemas,
    schema: ZodType<Input>,
    run: (args: { identity: Identity; input: Input }, request: Request) => Promise<Result<Output>>
  ) {
    app.post(`${API_PREFIX}/operations/${operation}`, authBoundary, async (c) => {
      const body: unknown = await c.req.json().catch(() => undefined)
      const parsed = schema.safeParse(body)
      if (!parsed.success) {
        return c.json(
          { error: { code: 'invalid-input', message: 'Invalid request', retryable: false } },
          400
        )
      }
      const result = await run({ identity: c.get('identity'), input: parsed.data }, c.req.raw)
      return result.kind === 'ok'
        ? c.json(result.value)
        : c.json({ error: result.error }, ERROR_HTTP_STATUS[result.error.code])
    })
  }
  return { app, route }
}
