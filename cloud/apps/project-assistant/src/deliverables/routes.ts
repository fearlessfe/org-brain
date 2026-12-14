import {
  API_PREFIX,
  ERROR_HTTP_STATUS,
  OperationSchemas,
  type Identity,
  type Operation,
  type Result
} from '@orca-cloud/project-assistant-contract'
import { Hono, type MiddlewareHandler } from 'hono'
import type { createProjectDeliverableDomain } from './project-deliverables.js'

type Environment = { Variables: { identity: Identity } }
type Domain = ReturnType<typeof createProjectDeliverableDomain>

export function createDeliverableRoutes(options: {
  domain: Domain
  authBoundary: MiddlewareHandler<Environment>
}) {
  const app = new Hono<Environment>()
  function route<N extends keyof Domain & Operation>(operation: N) {
    app.post(`${API_PREFIX}/operations/${operation}`, options.authBoundary, async (c) => {
      const body: unknown = await c.req.json().catch(() => undefined)
      const parsed = OperationSchemas[operation].input.safeParse(body)
      if (!parsed.success) {
        return c.json(
          { error: { code: 'invalid-input', message: 'Invalid request', retryable: false } },
          400
        )
      }
      const run = options.domain[operation] as (args: {
        identity: Identity
        input: unknown
      }) => Promise<Result<unknown>>
      const result = await run({ identity: c.get('identity'), input: parsed.data })
      return result.kind === 'ok'
        ? c.json(result.value)
        : c.json({ error: result.error }, ERROR_HTTP_STATUS[result.error.code])
    })
  }
  route('createProjectDeliverable')
  route('createProjectDeliverableRevision')
  route('completeProjectDeliverableUpload')
  route('listProjectDeliverables')
  route('getProjectDeliverablePreview')
  return app
}
