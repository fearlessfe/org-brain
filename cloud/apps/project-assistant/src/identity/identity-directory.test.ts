import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { getRequestListener } from '@hono/node-server'
import { Hono } from 'hono'
import { SignJWT } from 'jose'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createSupabaseIdentityVerifier } from './supabase-identity.js'

describe('signed identity with trusted account status', () => {
  const subject = randomUUID()
  const jwtSecret = randomBytes(32).toString('hex')
  const serviceKey = randomBytes(32).toString('hex')
  const issuer = 'http://localhost/auth/v1'
  const config = { issuer, audience: 'authenticated', jwtSecret } as const
  let server: ReturnType<typeof createServer>
  let url: string
  let token: string
  let state: 'active' | 'banned' | 'deleted' | 'unavailable' = 'active'
  let holdResponse: Promise<void> | undefined
  let directoryRequests = 0
  let loggedOut = false
  beforeAll(async () => {
    const remote = new Hono()
    remote.get('/admin/users/:id', async (c) => {
      directoryRequests++
      await holdResponse
      if (c.req.header('Authorization') !== `Bearer ${serviceKey}`) return c.body(null, 401)
      if (state === 'unavailable') return c.json({ message: 'upstream-private-details' }, 503)
      if (state === 'deleted') return c.json({ message: 'missing user' }, 404)
      return c.json({
        id: c.req.param('id'),
        banned_until: state === 'banned' ? '2099-01-01T00:00:00Z' : null
      })
    })
    remote.post('/logout', (c) => {
      loggedOut = true
      return c.body(null, 204)
    })
    server = createServer(getRequestListener(remote.fetch))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing directory listener')
    url = `http://127.0.0.1:${address.port}`
    const now = Math.floor(Date.now() / 1000)
    token = await new SignJWT({
      sub: subject,
      iss: issuer,
      aud: 'authenticated',
      role: 'authenticated',
      session_id: randomUUID(),
      is_anonymous: false,
      iat: now,
      exp: now + 3600
    })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .sign(new TextEncoder().encode(jwtSecret))
  })
  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    )
  })

  it('rejects the same unexpired signed token immediately after ban/deletion and during outage', async () => {
    const verifier = createSupabaseIdentityVerifier({
      ...config,
      directory: { url, apiKey: serviceKey }
    })
    state = 'active'
    expect(await verifier.verifyAccessToken(token)).toMatchObject({
      kind: 'ok',
      value: { subject }
    })
    for (const status of ['banned', 'deleted', 'unavailable'] as const) {
      state = status
      const result = await verifier.verifyAccessToken(token)
      expect(result).toMatchObject({
        kind: 'error',
        error:
          status === 'unavailable'
            ? { code: 'service-unavailable', retryable: true }
            : { code: 'unauthenticated', retryable: false }
      })
      expect(JSON.stringify(result)).not.toContain(serviceKey)
      expect(JSON.stringify(result)).not.toContain(token)
      expect(JSON.stringify(result)).not.toContain('upstream-private-details')
    }
  })

  it('shares concurrent account reads and checks again after they settle', async () => {
    state = 'active'
    const verifier = createSupabaseIdentityVerifier({
      ...config,
      directory: { url, apiKey: serviceKey }
    })
    const before = directoryRequests
    const { promise, resolve } = Promise.withResolvers<void>()
    holdResponse = promise
    const burst = Promise.all(Array.from({ length: 100 }, () => verifier.verifyAccessToken(token)))
    try {
      await vi.waitFor(() => expect(directoryRequests).toBe(before + 1))
    } finally {
      holdResponse = undefined
      resolve()
    }
    expect((await burst).every((result) => result.kind === 'ok')).toBe(true)
    expect(directoryRequests).toBe(before + 1)
    state = 'banned'
    expect(await verifier.verifyAccessToken(token)).toMatchObject({
      error: { code: 'unauthenticated' }
    })
    expect(directoryRequests).toBe(before + 2)
  })

  it('keeps account membership semantics separate from session logout', async () => {
    state = 'active'
    const verifier = createSupabaseIdentityVerifier({
      ...config,
      directory: { url, apiKey: serviceKey }
    })
    expect((await fetch(`${url}/logout`, { method: 'POST' })).status).toBe(204)
    expect(loggedOut).toBe(true)
    expect(await verifier.verifyAccessToken(token)).toMatchObject({
      kind: 'ok',
      value: { subject }
    })
  })

  it('preserves offline verification when directory is absent and rejects bad signatures before I/O', async () => {
    state = 'unavailable'
    const before = directoryRequests
    expect(await createSupabaseIdentityVerifier(config).verifyAccessToken(token)).toMatchObject({
      kind: 'ok'
    })
    const verifier = createSupabaseIdentityVerifier({
      ...config,
      directory: { url, apiKey: serviceKey }
    })
    expect(await verifier.verifyAccessToken(`${token}tampered`)).toMatchObject({ kind: 'error' })
    expect(directoryRequests).toBe(before)
  })
})
