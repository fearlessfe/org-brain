import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { createProjectAssistantClient } from './project-assistant-client'
import { memoryStore } from './client-test-fixture'

it.runIf(process.env.ORCA_REAL_PROJECT_ASSISTANT_AUTH_TEST === '1')(
  'uses the desktop client against real self-hosted Auth',
  async () => {
    const env = z
      .object({
        PROJECT_ASSISTANT_AUTH_URL: z.string().url(),
        PROJECT_ASSISTANT_AUTH_ANON_KEY: z.string().min(1),
        PROJECT_ASSISTANT_AUTH_SERVICE_ROLE_KEY: z.string().min(1)
      })
      .parse(process.env)
    const email = `p10-${randomUUID()}@example.com`
    const password = `P10-${randomUUID()}-password`
    const authUrl = env.PROJECT_ASSISTANT_AUTH_URL
    const store = memoryStore()
    const client = createProjectAssistantClient({
      config: {
        apiUrl: 'http://localhost:4319',
        authUrl,
        anonKey: env.PROJECT_ASSISTANT_AUTH_ANON_KEY,
        callbackUrl: 'orca://project-assistant/auth-callback',
        allowDevelopmentLoopback: true
      },
      credentialStore: store
    })
    let userId: string | undefined
    const adminHeaders = {
      apikey: env.PROJECT_ASSISTANT_AUTH_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.PROJECT_ASSISTANT_AUTH_SERVICE_ROLE_KEY}`,
      'Content-Type': 'application/json'
    }
    try {
      const created = await fetch(`${authUrl}/admin/users`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ email, password, email_confirm: true })
      })
      expect(created.status).toBe(200)
      const user = z.object({ id: z.string().uuid() }).parse(await created.json())
      userId = user.id
      expect((await client.bridge.signIn({ email, password })).kind).toBe('ok')
      const first = await store.read()
      if (!first) {
        throw new Error('Missing client session')
      }
      client.dispose()
      await store.write({ ...first, expiresAt: 1 })
      const restarted = createProjectAssistantClient({
        config: {
          apiUrl: 'http://localhost:4319',
          authUrl,
          anonKey: env.PROJECT_ASSISTANT_AUTH_ANON_KEY,
          callbackUrl: 'orca://project-assistant/auth-callback',
          allowDevelopmentLoopback: true
        },
        credentialStore: store
      })
      try {
        expect((await restarted.bridge.getSession({})).kind).toBe('ok')
        expect((await store.read())?.refreshToken !== first.refreshToken).toBe(true)
        const newPassword = `P10-${randomUUID()}-new-password`
        expect((await restarted.bridge.updatePassword({ password: newPassword })).kind).toBe('ok')
        expect((await restarted.bridge.signOut({})).kind).toBe('ok')
        expect((await restarted.bridge.signIn({ email, password })).kind).toBe('error')
        expect((await restarted.bridge.signIn({ email, password: newPassword })).kind).toBe('ok')
        expect((await restarted.bridge.signOut({})).kind).toBe('ok')
        expect(await store.read()).toBeNull()
      } finally {
        restarted.dispose()
      }
    } finally {
      client.dispose()
      if (userId) {
        const deleted = await fetch(`${authUrl}/admin/users/${userId}`, {
          method: 'DELETE',
          headers: adminHeaders
        })
        expect([200, 204].includes(deleted.status)).toBe(true)
      }
    }
  },
  60_000
)
