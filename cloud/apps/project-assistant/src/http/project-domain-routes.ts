import { clientResponseParts } from './client-response-parts.js'
import {
  API_PREFIX,
  ERROR_HTTP_STATUS,
  OperationSchemas,
  RESPONSE_PARTS_HEADER,
  USER_REQUESTS_HEADER,
  type Identity,
  type Result
} from '@orca-cloud/project-assistant-contract'
import { Hono, type MiddlewareHandler } from 'hono'
import type { ZodType } from 'zod'
import type { ProjectDomain } from '../project-domain/project-domain.js'

type DomainEnvironment = { Variables: { identity: Identity } }

export function createProjectDomainRoutes(options: {
  domain: ProjectDomain
  authBoundary: MiddlewareHandler<DomainEnvironment>
}) {
  const app = new Hono<DomainEnvironment>()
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
      if (result.kind === 'ok' && operation === 'listMessages') {
        const page = OperationSchemas.listMessages.output.parse(result.value)
        return c.json({
          ...page,
          items: page.items.map(({ parts, ...message }) => ({
            ...message,
            ...(c.req.header(RESPONSE_PARTS_HEADER) === '1' && parts
              ? { parts: clientResponseParts(parts, c.req.header(USER_REQUESTS_HEADER)) }
              : {})
          }))
        })
      }
      return result.kind === 'ok'
        ? c.json(result.value)
        : c.json({ error: result.error }, ERROR_HTTP_STATUS[result.error.code])
    })
  }
  route('listProjects', OperationSchemas.listProjects.input, options.domain.listProjects)
  route('createProject', OperationSchemas.createProject.input, options.domain.createProject)
  route('updateProject', OperationSchemas.updateProject.input, options.domain.updateProject)
  route(
    'listConversations',
    OperationSchemas.listConversations.input,
    options.domain.listConversations
  )
  route(
    'createConversation',
    OperationSchemas.createConversation.input,
    options.domain.createConversation
  )
  route('listMessages', OperationSchemas.listMessages.input, options.domain.listMessages)
  route('getMessage', OperationSchemas.getMessage.input, options.domain.getMessage)
  route(
    'getMessageImage',
    OperationSchemas.getMessageImage.input,
    options.domain.getMessageImage
  )
  return app
}
