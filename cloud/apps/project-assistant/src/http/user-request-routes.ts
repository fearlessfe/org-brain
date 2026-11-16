import type { UserRequests } from '../user-requests/user-requests.js'
import {
  API_PREFIX,
  ERROR_HTTP_STATUS,
  SecretOperationSchemas,
  UserRequestOperationSchemas,
  type Identity,
  type Result
} from '@orca-cloud/project-assistant-contract'
import { Hono, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { ZodType } from 'zod'
import type { CloudSecrets } from '../cloud-secrets/credential-domain.js'
import type { AuthEnvironment } from './auth-boundary.js'

export function createUserRequestRoutes(options: {
  userRequests?: UserRequests
  secrets?: CloudSecrets
  authBoundary: MiddlewareHandler<AuthEnvironment>
}) {
  const app = new Hono<AuthEnvironment>()
  function route<Input, Output>(
    name: string,
    schema: { input: ZodType<Input>; output: ZodType<Output> },
    run: ((args: { identity: Identity; input: Input }) => Promise<Result<Output>>) | undefined
  ) {
    app.post(
      `${API_PREFIX}/operations/${name}`,
      options.authBoundary,
      bodyLimit({
        maxSize: 512 * 1024,
        onError: (c) =>
          c.json(
            {
              error: { code: 'input-too-large', message: 'Request is too large', retryable: false }
            },
            413
          )
      }),
      async (c) => {
        const parsed = schema.input.safeParse(await c.req.json().catch(() => undefined))
        if (!parsed.success)
          return c.json(
            {
              error: {
                code: 'invalid-input',
                message: 'Invalid user request',
                retryable: false
              }
            },
            400
          )
        if (!run)
          return c.json(
            {
              error: {
                code: 'unsupported-capability',
                message: 'User interaction is not configured',
                retryable: false
              }
            },
            501
          )
        const result = await run({ identity: c.get('identity'), input: parsed.data })
        if (result.kind === 'error')
          return c.json({ error: result.error }, ERROR_HTTP_STATUS[result.error.code])
        const output = schema.output.safeParse(result.value)
        if (!output.success)
          return c.json(
            {
              error: {
                code: 'service-unavailable',
                message: 'User interaction service unavailable',
                retryable: true
              }
            },
            503
          )
        return c.json(output.data)
      }
    )
  }
  route(
    'getUserRequestCapability',
    UserRequestOperationSchemas.getUserRequestCapability,
    options.userRequests?.getUserRequestCapability
  )
  route(
    'getUserRequest',
    UserRequestOperationSchemas.getUserRequest,
    options.userRequests?.getUserRequest
  )
  route(
    'answerUserRequest',
    UserRequestOperationSchemas.answerUserRequest,
    options.userRequests?.answerUserRequest
  )
  route(
    'getSecretCapability',
    SecretOperationSchemas.getSecretCapability,
    options.secrets?.getSecretCapability ??
      (async () => ({
        kind: 'ok',
        value: {
          protocol: 'orca-cloud-secrets-v1',
          input: false,
          use: false,
          serverName: 'Cloud Agent server'
        }
      }))
  )
  route(
    'getSecretRequest',
    SecretOperationSchemas.getSecretRequest,
    options.secrets?.getSecretRequest
  )
  route('submitSecret', SecretOperationSchemas.submitSecret, options.secrets?.submitSecret)
  route(
    'resolveSecretRequest',
    SecretOperationSchemas.resolveSecretRequest,
    options.secrets?.resolveSecretRequest
  )
  return app
}
