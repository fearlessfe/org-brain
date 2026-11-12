import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { SignJWT, decodeJwt } from 'jose'
import { createAuthBoundary } from '../dist/http/auth-boundary.js'
import {
  createSupabaseIdentityVerifier,
  loadIdentityConfig
} from '../dist/identity/supabase-identity.js'
import { check, createAuthTestClient } from './real-auth-client.mjs'

const required = [
  'PROJECT_ASSISTANT_AUTH_URL',
  'PROJECT_ASSISTANT_AUTH_ANON_KEY',
  'PROJECT_ASSISTANT_AUTH_SERVICE_ROLE_KEY',
  'PROJECT_ASSISTANT_AUTH_JWT_SECRET',
  'PROJECT_ASSISTANT_AUTH_ISSUER',
  'PROJECT_ASSISTANT_AUTH_AUDIENCE',
  'PROJECT_ASSISTANT_AUTH_MAILPIT_URL'
]
const missing = required.filter((name) => !process.env[name])
if (missing.length) {
  console.error(JSON.stringify({ status: 'not-executed', task: 'P01', missing }))
  process.exit(1)
}

const identityConfig = loadIdentityConfig(process.env)
const client = createAuthTestClient({
  authUrl: process.env.PROJECT_ASSISTANT_AUTH_URL.replace(/\/$/, ''),
  mailpitUrl: process.env.PROJECT_ASSISTANT_AUTH_MAILPIT_URL.replace(/\/$/, ''),
  anonKey: process.env.PROJECT_ASSISTANT_AUTH_ANON_KEY
})
const results = {}
let userId
let server
let step = 'setup'

try {
  const app = new Hono()
  app.use(
    '/protected',
    createAuthBoundary({ verifier: createSupabaseIdentityVerifier(identityConfig) })
  )
  app.post('/protected', (c) => c.json(c.get('identity')))
  server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
  if (!server.listening) await once(server, 'listening')
  const address = server.address()
  check(address && typeof address === 'object', 'listener')
  async function protectedRequest(token, expectedStatus, expectedSubject) {
    const response = await fetch(`http://127.0.0.1:${address.port}/protected`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ subject: randomUUID() }),
      signal: AbortSignal.timeout(15000)
    })
    check(response.status === expectedStatus, 'protected-status')
    const body = await response.json()
    if (expectedSubject) check(body.subject === expectedSubject, 'protected-subject')
    else check(body.error?.code === 'unauthenticated', 'protected-rejection')
  }
  const email = `p01-${randomUUID()}@example.test`
  const password = randomBytes(24).toString('base64url')
  const newPassword = randomBytes(24).toString('base64url')

  step = 'signup'
  const signup = await client.auth('/signup', { data: { email, password } })
  results.signup_http_status = signup.status
  if (
    typeof signup.body?.error_code === 'string' &&
    /^[a-z_]{1,64}$/.test(signup.body.error_code)
  ) {
    results.signup_error_code = signup.body.error_code
  }
  check(signup.status === 200 && typeof signup.body.id === 'string', step)
  userId = signup.body.id
  check(!signup.body.email_confirmed_at, 'requires-confirmation')
  const beforeConfirmation = await client.auth('/token?grant_type=password', {
    data: { email, password }
  })
  check(
    beforeConfirmation.status === 400 &&
      beforeConfirmation.body.error_code === 'email_not_confirmed',
    'unconfirmed-login'
  )

  step = 'email-confirmation'
  const confirmation = await client.auth('/verify', {
    data: { type: 'signup', token_hash: await client.verificationToken(email, 'signup') }
  })
  check(confirmation.status === 200, step)
  results.signup_email_confirmation = true

  step = 'login-protected-route'
  let session = await client.auth('/token?grant_type=password', { data: { email, password } })
  check(session.status === 200 && session.body.user.id === userId, step)
  await protectedRequest(session.body.access_token, 200, userId)
  results.login_protected_route_server_subject = true

  step = 'refresh'
  session = await client.auth('/token?grant_type=refresh_token', {
    data: { refresh_token: session.body.refresh_token }
  })
  check(session.status === 200, step)
  await protectedRequest(session.body.access_token, 200, userId)
  results.refreshed_token_protected_route = true

  step = 'credential-negative-cases'
  const claims = decodeJwt(session.body.access_token)
  const signingKey = new TextEncoder().encode(identityConfig.jwtSecret)
  for (const change of [
    { exp: 1 },
    { iss: 'https://orca-cloud.example.test' },
    { aud: 'relay' },
    { purpose: 'host-control' }
  ]) {
    const token = await new SignJWT({ ...claims, ...change })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .sign(signingKey)
    await protectedRequest(token, 401)
  }
  const tampered = session.body.access_token.split('.')
  tampered[1] = Buffer.from(JSON.stringify({ ...claims, sub: randomUUID() })).toString('base64url')
  await protectedRequest(tampered.join('.'), 401)
  await protectedRequest(process.env.PROJECT_ASSISTANT_AUTH_ANON_KEY, 401)
  await protectedRequest(process.env.PROJECT_ASSISTANT_AUTH_SERVICE_ROLE_KEY, 401)
  results.expired_tampered_wrong_issuer_audience_purpose_and_service_tokens_rejected = true

  step = 'password-recovery'
  const recovery = await client.auth('/recover', { data: { email } })
  check(recovery.status === 200, step)
  const recoverySession = await client.auth('/verify', {
    data: { type: 'recovery', token_hash: await client.verificationToken(email, 'recovery') }
  })
  check(recoverySession.status === 200, 'recovery-verification')
  const update = await client.auth('/user', {
    method: 'PUT',
    token: recoverySession.body.access_token,
    data: { password: newPassword }
  })
  check(update.status === 200, 'password-update')
  const oldLogin = await client.auth('/token?grant_type=password', { data: { email, password } })
  check(
    oldLogin.status === 400 && oldLogin.body.error_code === 'invalid_credentials',
    'old-password-rejected'
  )
  session = await client.auth('/token?grant_type=password', {
    data: { email, password: newPassword }
  })
  check(session.status === 200, 'new-password-login')
  await protectedRequest(session.body.access_token, 200, userId)
  results.password_recovery_old_password_rejected_new_password_accepted = true

  step = 'logout'
  const logout = await client.auth('/logout', { method: 'POST', token: session.body.access_token })
  check(logout.status === 204, step)
  const revokedRefresh = await client.auth('/token?grant_type=refresh_token', {
    data: { refresh_token: session.body.refresh_token }
  })
  check([400, 401, 403].includes(revokedRefresh.status), 'revoked-refresh')
  await protectedRequest(session.body.access_token, 200, userId)
  results.logout_revokes_refresh_access_jwt_valid_until_expiry = true
} catch (error) {
  results.failed_step = step
  results.failure =
    error instanceof Error && /^[a-z][a-z-]{0,63}$/.test(error.message)
      ? error.message
      : 'request-failed'
  process.exitCode = 1
} finally {
  try {
    if (userId) {
      const deleted = await client.auth(`/admin/users/${encodeURIComponent(userId)}`, {
        method: 'DELETE',
        token: process.env.PROJECT_ASSISTANT_AUTH_SERVICE_ROLE_KEY
      })
      check(deleted.status === 200, 'user-cleanup')
      results.test_user_deleted = true
    }
    await client.cleanupMail()
    results.test_mail_deleted = true
  } catch {
    results.cleanup_failed = true
    process.exitCode = 1
  }
  if (server)
    await new Promise((resolve) => {
      server.close(resolve)
      server.closeAllConnections()
    })
}
console.log(
  JSON.stringify({ status: process.exitCode ? 'failed' : 'passed', task: 'P01', results }, null, 2)
)
