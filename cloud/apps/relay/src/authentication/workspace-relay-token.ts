import { createPrivateKey, createPublicKey } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Hono } from 'hono'
import { SignJWT } from 'jose'
import { z } from 'zod'
import { decodeCanonicalBase64, relayHostId } from './relay-host-key.js'
import { readBearer } from './relay-token-verifier.js'

const HostRequest = z.strictObject({
  relayHostId: z.string().length(16),
  hostPublicKeyB64: z.string().length(44)
})
const Account = z.object({
  id: z.uuid(),
  role: z.literal('authenticated'),
  aud: z.literal('authenticated'),
  is_anonymous: z.literal(false),
  email_confirmed_at: z.string().min(1)
})

export function workspaceRelayIssuer(config: { userUrl: string; keyFile: string }, issuer: string) {
  const key = createPrivateKey(readFileSync(config.keyFile))
  if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('Workspace relay signing requires a P-256 private key')
  }
  const publicKey = createPublicKey(key).export({ format: 'jwk' })
  const app = new Hono()
  app.get('/.well-known/workspace-relay-jwks.json', (context) =>
    context.json({ keys: [{ ...publicKey, kid: 'relay-1', alg: 'ES256', use: 'sig' }] })
  )
  app.post('/v1/desktop/auth/relay-token', async (context) => {
    context.header('Cache-Control', 'no-store')
    const token = readBearer(context.req.header('authorization'))
    if (!token || token.length > 8192) return context.json({ error: 'unauthorized' }, 401)
    const host = HostRequest.safeParse(await context.req.json().catch(() => null))
    const publicKey = host.success && decodeCanonicalBase64(host.data.hostPublicKeyB64, 32)
    if (!host.success || !publicKey || relayHostId(publicKey) !== host.data.relayHostId) {
      return context.json({ error: 'invalid_host' }, 400)
    }
    try {
      const response = await fetch(config.userUrl, {
        headers: { authorization: `Bearer ${token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(5000)
      })
      if (!response.ok) {
        await response.body?.cancel()
        return context.json({ error: 'account_unavailable' }, response.status >= 500 ? 503 : 401)
      }
      const account = Account.safeParse(await response.json())
      if (!account.success) return context.json({ error: 'unauthorized' }, 401)
      const expires = Math.floor(Date.now() / 1000) + 600
      const relayToken = await new SignJWT({
        prof: account.data.id,
        purpose: 'host-control',
        relayHostId: host.data.relayHostId
      })
        .setProtectedHeader({ alg: 'ES256', kid: 'relay-1' })
        .setIssuer(issuer)
        .setAudience('orca-relay')
        .setSubject(account.data.id)
        .setIssuedAt()
        .setExpirationTime(expires)
        .sign(key)
      return context.json({ relayToken, expiresAt: expires * 1000 })
    } catch {
      return context.json({ error: 'account_unavailable' }, 503)
    }
  })
  return app
}
