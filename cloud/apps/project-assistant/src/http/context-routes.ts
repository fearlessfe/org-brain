import {
  API_PREFIX,
  ERROR_HTTP_STATUS,
  OperationSchemas,
  type Identity,
  type Result
} from '@orca-cloud/project-assistant-contract'
import { Hono, type MiddlewareHandler } from 'hono'
import type { ZodType } from 'zod'
import type { ContextDomain } from '../project-context/context-domain.js'

type ContextEnvironment = { Variables: { identity: Identity } }

export function createContextRoutes(options: {
  domain: ContextDomain
  authBoundary: MiddlewareHandler<ContextEnvironment>
}) {
  const app = new Hono<ContextEnvironment>()
  function route<Input, Output>(
    operation: string,
    schema: ZodType<Input>,
    run: (args: { identity: Identity; input: Input }) => Promise<Result<Output>>
  ) {
    app.post(`${API_PREFIX}/operations/${operation}`, options.authBoundary, async (c) => {
      const body: unknown = await c.req.json().catch(() => undefined)
      const parsed = schema.safeParse(body)
      if (!parsed.success)
        return c.json(
          { error: { code: 'invalid-input', message: 'Invalid request', retryable: false } },
          400
        )
      const result = await run({ identity: c.get('identity'), input: parsed.data })
      return result.kind === 'ok'
        ? c.json(result.value)
        : c.json({ error: result.error }, ERROR_HTTP_STATUS[result.error.code])
    })
  }
  route('listProposals', OperationSchemas.listProposals.input, options.domain.listProposals)
  route('resolveProposal', OperationSchemas.resolveProposal.input, options.domain.resolveProposal)
  route('getContext', OperationSchemas.getContext.input, options.domain.getContext)
  route('patchContext', OperationSchemas.patchContext.input, options.domain.patchContext)
  route('restoreContext', OperationSchemas.restoreContext.input, options.domain.restoreContext)
  route('getSnapshot', OperationSchemas.getSnapshot.input, options.domain.getSnapshot)
  return app
}
