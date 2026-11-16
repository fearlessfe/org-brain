import { randomUUID } from 'node:crypto'
import { IdentitySchema } from '@orca-cloud/project-assistant-contract'
import { expect, it } from 'vitest'
import { createUserRequestRoutes } from './user-request-routes.js'

function app() {
  return createUserRequestRoutes({
    authBoundary: async (c, next) => {
      if (!c.req.header('Authorization'))
        return c.json(
          {
            error: { code: 'unauthenticated', message: 'Authentication required', retryable: false }
          },
          401
        )
      c.set(
        'identity',
        IdentitySchema.parse({
          kind: 'project-assistant-user',
          issuer: 'https://auth.example.test',
          subject: randomUUID()
        })
      )
      await next()
    }
  })
}

it('authenticates the capability probe and reports an unconfigured service honestly', async () => {
  const route = '/v1/project-assistant/operations/getSecretCapability'
  expect((await app().request(route, { method: 'POST', body: '{}' })).status).toBe(401)
  const response = await app().request(route, {
    method: 'POST',
    body: '{}',
    headers: { Authorization: 'Bearer fixture' }
  })
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({
    protocol: 'orca-cloud-secrets-v1',
    input: false,
    use: false
  })
})

it('does not echo submitted values in validation or unavailable errors', async () => {
  const canary = 'private-credential-body'
  const body = {
    id: randomUUID(),
    turnId: randomUUID(),
    expectedAttemptId: randomUUID(),
    value: canary
  }
  for (const input of [body, { ...body, id: 'invalid' }]) {
    const response = await app().request('/v1/project-assistant/operations/submitSecret', {
      method: 'POST',
      body: JSON.stringify(input),
      headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/json' }
    })
    expect([400, 501]).toContain(response.status)
    expect(await response.text()).not.toContain(canary)
  }
})
