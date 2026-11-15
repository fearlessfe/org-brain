import { expect, it } from 'vitest'
import {
  ATTEMPT_ID,
  TURN_ID,
  fixture,
  json,
  memoryStore,
  requestJson,
  stored
} from './client-test-fixture'

const address = {
  id: '55555555-5555-4555-8555-555555555555',
  turnId: TURN_ID,
  expectedAttemptId: ATTEMPT_ID
}

it('sends a credential only through the authenticated credential operation and returns a receipt', async () => {
  const canary = 'private-test-credential-never-a-message'
  const observed: unknown[] = []
  const { client } = await fixture(async (request, response) => {
    expect(request.url).toBe('/v1/project-assistant/operations/submitSecret')
    expect(request.headers.authorization).toBe(`Bearer ${stored().accessToken}`)
    observed.push(await requestJson(request))
    json(response, { credentialName: 'smtp-password', status: 'submitted' })
  }, memoryStore(stored()))

  const result = await client.bridge.submitSecret({ ...address, value: canary })
  expect(observed).toEqual([{ ...address, value: canary }])
  expect(result).toEqual({
    kind: 'ok',
    value: { credentialName: 'smtp-password', status: 'submitted' }
  })
  expect(JSON.stringify(result)).not.toContain(canary)
})

it('does not forward credential values echoed by an erroring service', async () => {
  const canary = 'credential-echo-must-be-redacted'
  const { client } = await fixture((_request, response) => {
    json(
      response,
      { error: { code: 'service-unavailable', message: canary, retryable: true } },
      503
    )
  }, memoryStore(stored()))
  const result = await client.bridge.submitSecret({ ...address, value: canary })
  expect(result.kind).toBe('error')
  expect(JSON.stringify(result)).not.toContain(canary)
})

it('rejects value-bearing tool receipts without returning the extra field', async () => {
  const canary = 'no-plaintext-in-receipts'
  const { client } = await fixture((_request, response) => {
    json(response, { credentialName: 'smtp-password', status: 'submitted', value: canary })
  }, memoryStore(stored()))
  const result = await client.bridge.submitSecret({ ...address, value: canary })
  expect(result.kind).toBe('error')
  expect(JSON.stringify(result)).not.toContain(canary)
})
