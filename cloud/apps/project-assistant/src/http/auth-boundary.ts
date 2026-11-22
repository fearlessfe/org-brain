import { ERROR_HTTP_STATUS, type Identity } from '@orca-cloud/project-assistant-contract'
import type { MiddlewareHandler } from 'hono'
import { unauthenticated, type IdentityVerifier } from '../identity/supabase-identity.js'

export type AuthEnvironment = { Variables: { identity: Identity } }

export function createAuthBoundary(input: {
  verifier: IdentityVerifier
}): MiddlewareHandler<AuthEnvironment> {
  return async (c, next) => {
    const authorization = c.req.header('Authorization')
    const token =
      authorization && authorization.length <= 8199
        ? /^Bearer ([^\s,]+)$/i.exec(authorization)?.[1]
        : undefined
    const result = token ? await input.verifier.verifyAccessToken(token) : unauthenticated()
    c.header('Cache-Control', 'no-store')
    if (result.kind === 'error') {
      if (result.error.code === 'unauthenticated') c.header('WWW-Authenticate', 'Bearer')
      return c.json({ error: result.error }, ERROR_HTTP_STATUS[result.error.code])
    }
    c.set('identity', result.value)
    await next()
  }
}
