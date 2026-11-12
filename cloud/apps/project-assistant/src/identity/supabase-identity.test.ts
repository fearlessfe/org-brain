import { randomBytes } from 'node:crypto'
import { Hono } from 'hono'
import { SignJWT, UnsecuredJWT, type JWTPayload } from 'jose'
import { describe, expect, it } from 'vitest'
import { createAuthBoundary, type AuthEnvironment } from '../http/auth-boundary.js'
import { createSupabaseIdentityVerifier, loadIdentityConfig } from './supabase-identity.js'

const subject = '11111111-1111-4111-8111-111111111111'
const otherSubject = '22222222-2222-4222-8222-222222222222'
const issuer = 'http://localhost:18900/auth/v1'
const jwtSecret = randomBytes(32).toString('hex')
const config = { issuer, audience: 'authenticated', jwtSecret } as const
const verifier = createSupabaseIdentityVerifier(config)
const identity = { kind: 'project-assistant-user', issuer, subject }

async function signedToken(changes: JWTPayload = {}, secret = jwtSecret, algorithm = 'HS256') {
  const now = Math.floor(Date.now() / 1000)
  return new SignJWT({
    sub: subject,
    iss: issuer,
    aud: 'authenticated',
    role: 'authenticated',
    session_id: '33333333-3333-4333-8333-333333333333',
    is_anonymous: false,
    iat: now,
    exp: now + 3600,
    ...changes
  })
    .setProtectedHeader({ alg: algorithm, typ: 'JWT' })
    .sign(new TextEncoder().encode(secret))
}

describe('self-hosted Supabase identity', () => {
  it('constructs identity only from verified claims and ignores mutable user metadata', async () => {
    const token = await signedToken({
      user_metadata: { sub: otherSubject, role: 'service_role' },
      email: 'p01@example.test'
    })
    expect(await verifier.verifyAccessToken(token)).toEqual({ kind: 'ok', value: identity })
  })

  it.each([
    ['other issuer', { iss: 'https://orca-cloud.example.test' }],
    ['missing issuer', { iss: undefined }],
    ['wrong audience', { aud: 'relay' }],
    ['mixed audience', { aud: ['authenticated', 'relay'] }],
    ['missing audience', { aud: undefined }],
    ['missing expiry', { exp: undefined }],
    ['expired', { exp: 1 }],
    ['fractional expiry', { exp: 1.5 }],
    ['future not-before', { nbf: 9_000_000_000 }],
    ['future issued-at', { iat: 9_000_000_000 }],
    ['missing issued-at', { iat: undefined }],
    ['expiry before issuance', { iat: 100, exp: 99 }],
    ['non-UUID subject', { sub: 'local-profile-id' }],
    ['missing subject', { sub: undefined }],
    ['anon credential', { role: 'anon' }],
    ['service credential', { role: 'service_role' }],
    ['anonymous user', { is_anonymous: true }],
    ['missing anonymous marker', { is_anonymous: undefined }],
    ['missing session', { session_id: undefined }],
    ['invalid session', { session_id: 'not-a-session' }],
    ['relay purpose', { purpose: 'host-control' }]
  ] satisfies Array<[string, JWTPayload]>)('rejects %s', async (_name, changes) => {
    expect(await verifier.verifyAccessToken(await signedToken(changes))).toEqual({
      kind: 'error',
      error: { code: 'unauthenticated', message: 'Authentication required', retryable: false }
    })
  })

  it('rejects wrong keys, changed payloads, unsupported algorithms and unsigned tokens', async () => {
    const token = await signedToken()
    const [header, payload, signature] = token.split('.')
    if (!payload) throw new Error('Expected signed fixture')
    const tampered = Buffer.from(JSON.stringify({ sub: otherSubject })).toString('base64url')
    for (const invalid of [
      await signedToken({}, randomBytes(32).toString('hex')),
      await signedToken({}, jwtSecret, 'HS384'),
      `${header}.${tampered}.${signature}`,
      new UnsecuredJWT({ sub: subject }).encode(),
      '',
      'malformed',
      'x'.repeat(8193)
    ]) {
      expect(await verifier.verifyAccessToken(invalid)).toMatchObject({
        kind: 'error',
        error: { code: 'unauthenticated' }
      })
    }
  })

  it('requires complete trusted configuration without exposing secret values', () => {
    expect(
      loadIdentityConfig({
        PROJECT_ASSISTANT_AUTH_ISSUER: issuer,
        PROJECT_ASSISTANT_AUTH_AUDIENCE: 'authenticated',
        PROJECT_ASSISTANT_AUTH_JWT_SECRET: jwtSecret
      })
    ).toEqual(config)
    for (const env of [
      {},
      {
        PROJECT_ASSISTANT_AUTH_ISSUER: 'secret-token',
        PROJECT_ASSISTANT_AUTH_AUDIENCE: 'authenticated',
        PROJECT_ASSISTANT_AUTH_JWT_SECRET: 'secret-token'
      }
    ]) {
      expect(() => loadIdentityConfig(env)).toThrow(
        'Invalid project assistant identity configuration'
      )
      expect(() => loadIdentityConfig(env)).not.toThrow('secret-token')
    }
    expect(() => createSupabaseIdentityVerifier({ ...config, jwtSecret: 'short' })).toThrow()
  })
})

describe('HTTP authentication boundary', () => {
  function app() {
    const app = new Hono<AuthEnvironment>()
    app.use('/protected', createAuthBoundary({ verifier }))
    app.all('/protected', (c) => c.json(c.get('identity')))
    return app
  }

  it('takes identity from Bearer credentials despite a forged body and identity headers', async () => {
    const response = await app().request('/protected', {
      method: 'POST',
      headers: {
        Authorization: `bEaReR ${await signedToken()}`,
        'Content-Type': 'application/json',
        'X-User-Id': otherSubject
      },
      body: JSON.stringify({ subject: otherSubject, author: { subject: otherSubject } })
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(identity)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
  })

  it('does not accept credentials in query parameters or cookies', async () => {
    const token = await signedToken()
    const response = await app().request(`/protected?access_token=${token}`, {
      headers: { Cookie: `access_token=${token}` }
    })
    expect(response.status).toBe(401)
  })

  it('rejects missing, malformed, duplicate or expired credentials without leaking them', async () => {
    const token = await signedToken()
    for (const authorization of [
      '',
      `Basic ${token}`,
      `Bearer  ${token}`,
      `Bearer ${token}, Bearer ${token}`,
      `Bearer ${await signedToken({ exp: 1 })}`,
      `Bearer ${'x'.repeat(8193)}`
    ]) {
      const response = await app().request('/protected', {
        headers: { Authorization: authorization }
      })
      expect(response.status).toBe(401)
      expect(response.headers.get('WWW-Authenticate')).toBe('Bearer')
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(await response.json()).toEqual({
        error: { code: 'unauthenticated', message: 'Authentication required', retryable: false }
      })
    }
  })

  it('keeps simultaneous authenticated requests isolated', async () => {
    const server = app()
    const responses = await Promise.all(
      [subject, otherSubject].map(async (sub) => {
        const response = await server.request('/protected', {
          headers: { Authorization: `Bearer ${await signedToken({ sub })}` }
        })
        return response.json()
      })
    )
    expect(responses).toEqual([identity, { ...identity, subject: otherSubject }])
  })
})
