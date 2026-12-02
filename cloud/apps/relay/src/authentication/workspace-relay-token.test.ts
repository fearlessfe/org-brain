import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLocalJWKSet, jwtVerify } from 'jose'
import { afterEach, expect, it, vi } from 'vitest'
import { workspaceRelayIssuer } from './workspace-relay-token.js'

afterEach(() => vi.unstubAllGlobals())

it('binds the verified account and host key to a short-lived relay-only credential', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'workspace-relay-'))
  try {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const keyFile = join(directory, 'issuer.pem')
    writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
    const origin = 'https://relay.example.test'
    const userUrl = 'https://identity.example.test/auth/v1/user'
    const id = 'e141a06d-2e85-4af7-8ab9-fc44d1b5c1aa'
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (url !== userUrl || new Headers(init.headers).get('authorization') !== 'Bearer account') {
        return new Response(null, { status: 401 })
      }
      return Response.json({
        id,
        aud: 'authenticated',
        role: 'authenticated',
        is_anonymous: false,
        email_confirmed_at: '2026-01-01T00:00:00Z'
      })
    })
    const app = workspaceRelayIssuer({ userUrl, keyFile }, origin)
    const hostKey = Buffer.alloc(32, 7)
    const relayHostId = createHash('sha256').update(hostKey).digest('base64url').slice(0, 16)
    const mint = (token: string, host: string) =>
      app.request('/v1/desktop/auth/relay-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', authorization: 'Bearer ' + token },
        body: JSON.stringify({ relayHostId: host, hostPublicKeyB64: hostKey.toString('base64') })
      })
    expect((await mint('invalid', relayHostId)).status).toBe(401)
    expect((await mint('account', 'A'.repeat(16))).status).toBe(400)
    const response = await mint('account', relayHostId)
    expect(response.status).toBe(200)
    const { relayToken, expiresAt } = await response.json()
    const jwks = await (await app.request('/.well-known/workspace-relay-jwks.json')).json()
    const { payload } = await jwtVerify(relayToken, createLocalJWKSet(jwks), {
      algorithms: ['ES256'],
      issuer: origin,
      audience: 'orca-relay'
    })
    expect(payload).toMatchObject({ sub: id, prof: id, relayHostId, purpose: 'host-control' })
    expect(payload.exp! - payload.iat!).toBe(600)
    expect(expiresAt).toBe(payload.exp! * 1000)
    expect(jwks.keys[0]).not.toHaveProperty('d')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
