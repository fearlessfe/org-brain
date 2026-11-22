import { API_PREFIX, IdentitySchema, TurnEventSchema } from '@orca-cloud/project-assistant-contract'
import { SignJWT } from 'jose'
import { expect, it, vi } from 'vitest'
import { createTurnRoutes } from './turn-routes.js'
import type { GenerationDomain } from '../generation/generation-domain.js'

const identity = IdentitySchema.parse({
  kind: 'project-assistant-user',
  issuer: 'https://auth.example.test',
  subject: '10000000-0000-4000-8000-000000000001'
})
const turnId = '20000000-0000-4000-8000-000000000001'
const terminal = TurnEventSchema.parse({
  contractVersion: 1,
  turnId,
  attemptId: '30000000-0000-4000-8000-000000000001',
  sequence: 1,
  event: { kind: 'checkpoint', text: 'Answered', state: { kind: 'cancelled', checkpoint: 1 } }
})

it('keeps a quiet user-question stream alive without advancing its event cursor', async () => {
  const readEvents = vi.fn<GenerationDomain['readEvents']>().mockResolvedValue({
    kind: 'ok',
    value: { events: [], terminal: false, hasMore: false }
  })
  const unused = async () => {
    throw new Error('Unexpected turn mutation')
  }
  const verifyAccessToken = vi.fn(async () => ({ kind: 'ok' as const, value: identity }))
  const app = createTurnRoutes({
    domain: {
      submitTurn: unused,
      getTurn: unused,
      cancelTurn: unused,
      retryTurn: unused,
      readEvents
    },
    authBoundary: async (c, next) => {
      c.set('identity', identity)
      await next()
    },
    verifier: { verifyAccessToken },
    pollMs: 1,
    heartbeatMs: 10
  })
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: 'HS256' })
    .setExpirationTime('1h')
    .sign(new Uint8Array(32))
  const response = await app.request(`${API_PREFIX}/turns/${turnId}/events`, {
    headers: { Authorization: `Bearer ${token}` }
  })
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Missing SSE reader')
  const decoder = new TextDecoder()
  try {
    for (let index = 0; index < 3; index++) {
      const chunk = await reader.read()
      expect(chunk.done).toBe(false)
      expect(decoder.decode(chunk.value)).toBe(': keep-alive\n\n')
    }
    expect(verifyAccessToken).toHaveBeenCalledTimes(3)
    expect(readEvents.mock.calls.every(([call]) => call.input.after?.sequence === 0)).toBe(true)
    readEvents.mockResolvedValue({
      kind: 'ok',
      value: { events: [terminal], terminal: true, hasMore: false }
    })
    let wire = ''
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      wire += decoder.decode(chunk.value)
    }
    expect(wire).toContain(`id: ${turnId}:1`)
    expect(wire).toContain('Answered')
  } finally {
    await reader.cancel()
    reader.releaseLock()
  }
}, 2000)
