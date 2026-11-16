import { randomUUID } from 'node:crypto'
import { API_PREFIX } from '@orca-cloud/project-assistant-contract'
import { SignJWT } from 'jose'
import { serve } from '@hono/node-server'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  generationFixture,
  identity,
  stranger,
  ok
} from '../../test-support/generation-database.js'
import { createAuthBoundary } from '../http/auth-boundary.js'
import { createTurnRoutes } from '../http/turn-routes.js'
import { createSupabaseIdentityVerifier } from '../identity/supabase-identity.js'
import { createGenerationRunner } from './generation-runner.js'
import { createProjectDomainRoutes } from '../http/project-domain-routes.js'

const secret = 'P05-integration-secret-at-least-thirty-two-bytes'
const verifier = createSupabaseIdentityVerifier({
  issuer: identity.issuer,
  audience: 'authenticated',
  jwtSecret: secret
})
async function token(subject = identity.subject, expires = Math.floor(Date.now() / 1000) + 600) {
  return new SignJWT({ role: 'authenticated', session_id: randomUUID(), is_anonymous: false })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer(identity.issuer)
    .setAudience('authenticated')
    .setSubject(subject)
    .setIssuedAt(Math.floor(Date.now() / 1000) - 1)
    .setExpirationTime(expires)
    .sign(new TextEncoder().encode(secret))
}
describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'P05 HTTP and SSE with real JWT',
  () => {
    let fixture: Awaited<ReturnType<typeof generationFixture>>
    beforeAll(async () => {
      fixture = await generationFixture()
    })
    afterAll(async () => {
      await fixture?.close()
    })
    const app = () =>
      createTurnRoutes({
        domain: fixture.domain,
        authBoundary: createAuthBoundary({ verifier }),
        verifier,
        pollMs: 10
      })
    it('persists thought and tool activity and serves it only to capable clients', async () => {
      const { turn } = await fixture.queued()
      const run = createGenerationRunner({
        domain: fixture.domain,
        workerId: 'response-parts',
        leaseMs: 30000,
        prepare: async () => ({ kind: 'ok', value: await fixture.snapshot(turn) }),
        model: {
          async *stream() {
            yield {
              kind: 'activity',
              activity: { kind: 'reasoning', id: 'reason', text: 'Consider ' }
            }
            yield {
              kind: 'activity',
              activity: { kind: 'reasoning', id: 'reason', text: 'the context.' }
            }
            yield {
              kind: 'activity',
              activity: {
                kind: 'tool',
                id: 'lookup',
                name: 'memory_search',
                category: 'tool',
                state: 'running'
              }
            }
            yield {
              kind: 'activity',
              activity: {
                kind: 'tool',
                id: 'lookup',
                name: 'memory_search',
                category: 'tool',
                state: 'completed'
              }
            }
            yield { kind: 'delta', text: 'The answer.' }
            yield {
              kind: 'finished',
              reason: 'complete',
              usage: { inputTokens: 12, outputTokens: 3 }
            }
          }
        }
      })
      ok(await run({ identity, turnId: turn.id, signal: new AbortController().signal }))
      const application = app().route(
        '/',
        createProjectDomainRoutes({
          domain: fixture.projects,
          authBoundary: createAuthBoundary({ verifier })
        })
      )
      const authorization = { Authorization: `Bearer ${await token()}` }
      const expected = [
        { kind: 'reasoning', id: 'reason', text: 'Consider the context.' },
        { kind: 'tool', id: 'lookup', name: 'memory_search', category: 'tool', state: 'completed' },
        { kind: 'text', id: 'text-2', text: 'The answer.' }
      ]
      for (const capable of [false, true]) {
        const headers = { ...authorization, ...(capable ? { 'X-Orca-Response-Parts': '1' } : {}) }
        const stream = await application.request(`${API_PREFIX}/turns/${turn.id}/events`, {
          headers
        })
        const wire = await stream.text()
        expect(wire.includes('"parts"')).toBe(capable)
        expect(wire).toContain('The answer.')
        const history = await application.request(`${API_PREFIX}/operations/listMessages`, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ conversationId: turn.conversationId })
        })
        expect(history.status).toBe(200)
        const page = await history.json()
        expect(page.items.at(-1).text).toBe('The answer.')
        if (capable) expect(page.items.at(-1).parts).toEqual(expected)
        else expect(page.items.at(-1)).not.toHaveProperty('parts')
      }
    })
    it('requires auth and rejects forged body identity before creating a turn', async () => {
      const { conversation } = await fixture.conversation()
      const endpoint = `${API_PREFIX}/operations/submitTurn`
      expect((await app().request(endpoint, { method: 'POST' })).status).toBe(401)
      const headers = {
        Authorization: `Bearer ${await token()}`,
        'Content-Type': 'application/json'
      }
      const input = {
        conversationId: conversation.id,
        requestId: randomUUID(),
        text: 'hello',
        mode: { kind: 'chat' }
      }
      expect(
        (
          await app().request(endpoint, {
            method: 'POST',
            headers,
            body: JSON.stringify({ ...input, subject: stranger.subject })
          })
        ).status
      ).toBe(400)
      const result = await app().request(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(input)
      })
      expect(result.status).toBe(200)
      expect(await result.json()).toMatchObject({
        conversationId: conversation.id,
        attempt: { state: { kind: 'queued' } }
      })
    })
    it('replays committed terminal events and applies Last-Event-ID without new model work', async () => {
      const { turn } = await fixture.queued()
      ok(
        await fixture.domain.cancelTurn({
          identity,
          input: { turnId: turn.id, expectedAttemptId: turn.attempt.id, requestId: randomUUID() }
        })
      )
      const response = await app().request(`${API_PREFIX}/turns/${turn.id}/events`, {
        headers: { Authorization: `Bearer ${await token()}`, 'Last-Event-ID': `${turn.id}:1` }
      })
      expect(response.status).toBe(200)
      const body = await response.text()
      expect(body).toContain(`id: ${turn.id}:2`)
      expect(body).not.toContain(`id: ${turn.id}:1`)
      expect(body).toContain('cancelled')
      const denied = await app().request(`${API_PREFIX}/turns/${turn.id}/events`, {
        headers: { Authorization: `Bearer ${await token(stranger.subject)}` }
      })
      expect(denied.status).toBe(404)
      expect(
        (
          await app().request(`${API_PREFIX}/turns/${turn.id}/events`, {
            headers: { Authorization: `Bearer ${await token()}`, 'Last-Event-ID': `${turn.id}:99` }
          })
        ).status
      ).toBe(410)
    })
    it('stops an existing subscription after membership revocation', async () => {
      const { turn, project } = await fixture.queued()
      const response = await app().request(`${API_PREFIX}/turns/${turn.id}/events`, {
        headers: { Authorization: `Bearer ${await token()}` }
      })
      const reader = response.body?.getReader()
      if (!reader) throw new Error('No stream')
      expect((await reader.read()).done).toBe(false)
      await fixture.database.pool.query(
        "UPDATE project_assistant.project_members SET status='revoked' WHERE project_id=$1",
        [project.id]
      )
      expect(await reader.read()).toMatchObject({ done: true })
      reader.releaseLock()
    })
    it('closes a live stream when its JWT expires', async () => {
      const { turn } = await fixture.queued()
      const response = await app().request(`${API_PREFIX}/turns/${turn.id}/events`, {
        headers: {
          Authorization: `Bearer ${await token(identity.subject, Math.floor(Date.now() / 1000) + 1)}`
        }
      })
      const reader = response.body?.getReader()
      if (!reader) throw new Error('No stream')
      expect((await reader.read()).done).toBe(false)
      expect(await reader.read()).toMatchObject({ done: true })
      reader.releaseLock()
    })
    it('reconnects over a real TCP connection after aborting the first stream', async () => {
      const { turn } = await fixture.queued()
      const server = serve({ fetch: app().fetch, port: 0, hostname: '127.0.0.1' })
      await new Promise<void>((resolve) => server.once('listening', resolve))
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Missing listener')
      const url = `http://127.0.0.1:${address.port}${API_PREFIX}/turns/${turn.id}/events`
      const controller = new AbortController()
      try {
        const headers = { Authorization: `Bearer ${await token()}` }
        const first = await fetch(url, { headers, signal: controller.signal })
        const reader = first.body?.getReader()
        if (!reader) throw new Error('No stream')
        expect(new TextDecoder().decode((await reader.read()).value)).toContain(`${turn.id}:1`)
        controller.abort()
        await reader.cancel().catch(() => undefined)
        reader.releaseLock()
        ok(
          await fixture.domain.cancelTurn({
            identity,
            input: { turnId: turn.id, expectedAttemptId: turn.attempt.id, requestId: randomUUID() }
          })
        )
        const resumed = await fetch(url, {
          headers: { ...headers, 'Last-Event-ID': `${turn.id}:1` }
        })
        const body = await resumed.text()
        expect(body).toContain(`${turn.id}:2`)
        expect(body).not.toContain(`${turn.id}:1`)
      } finally {
        controller.abort()
        if ('closeAllConnections' in server) server.closeAllConnections()
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve()))
        )
      }
    })
  }
)
