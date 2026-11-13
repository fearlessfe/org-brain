import assert from 'node:assert/strict'
import { test } from 'node:test'
import { diagnosticModelTransport } from './real-model-diagnostics.mjs'

const url = 'https://model.example.test/messages'
test('records numeric billing errors without exposing keys or response prose', async () => {
  const events = []
  const payload = { error: { code: '1113', message: 'private-response' } }
  const response = new Response(JSON.stringify(payload), { status: 429 })
  const transport = diagnosticModelTransport({
    transport: async () => response,
    record: (event) => events.push(event)
  })
  const result = await transport(url, {
    body: JSON.stringify({ stream: true, messages: ['private-input'] }),
    headers: { 'x-api-key': 'private-key' }
  })
  assert.equal(result, response)
  assert.deepEqual(await result.json(), payload)
  assert.deepEqual(events, [
    { name: 'model-request', stage: 'answer', httpStatus: 429, providerCode: '1113' }
  ])
})
test('records extraction outcomes and usage without message text', async () => {
  const events = []
  const transport = diagnosticModelTransport({
    record: (event) => events.push(event),
    transport: async () =>
      new Response(
        JSON.stringify({
          stop_reason: 'end_turn',
          usage: { input_tokens: 10, output_tokens: 20 },
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                result: { kind: 'patch', disposition: 'explicit', patch: ['private-context'] }
              })
            }
          ]
        })
      )
  })
  await transport(url, { body: '{}' })
  assert.deepEqual(events, [
    {
      name: 'model-request',
      stage: 'extraction',
      httpStatus: 200,
      finishReason: 'end_turn',
      inputTokens: 10,
      outputTokens: 20,
      extractionKind: 'patch',
      disposition: 'explicit'
    }
  ])
})
test('does not consume a streaming answer', async () => {
  const events = []
  const response = new Response('data: private-stream\n\n')
  const transport = diagnosticModelTransport({
    transport: async () => response,
    record: (event) => events.push(event)
  })
  assert.equal(await transport(url, { body: '{"stream":true}' }), response)
  assert.equal(response.bodyUsed, false)
  assert.deepEqual(events, [{ name: 'model-request', stage: 'answer', httpStatus: 200 }])
})
test('preserves transport exceptions and records cancellation without error prose', async () => {
  const events = [],
    controller = new AbortController(),
    error = new Error('private-error')
  controller.abort()
  const transport = diagnosticModelTransport({
    record: (event) => events.push(event),
    transport: async () => {
      throw error
    }
  })
  await assert.rejects(
    transport(url, { body: '{}', signal: controller.signal }),
    (caught) => caught === error
  )
  assert.deepEqual(events, [{ name: 'model-request', stage: 'extraction', result: 'aborted' }])
})
test('does not log unknown provider error fields', async () => {
  const events = []
  const transport = diagnosticModelTransport({
    record: (event) => events.push(event),
    transport: async () => new Response('{"error":{"code":"private-secret"}}', { status: 500 })
  })
  await transport(url + '/count_tokens', { body: '{}' })
  assert.deepEqual(events, [
    { name: 'model-request', stage: 'count-tokens', httpStatus: 500, providerCode: 'unrecognized' }
  ])
})

test('redacts unknown numeric values instead of treating them as error codes', async () => {
  const events = []
  const transport = diagnosticModelTransport({
    record: (event) => events.push(event),
    transport: async () => new Response('{"error":{"code":"123456"}}', { status: 500 })
  })
  await transport(url, { body: '{}' })
  assert.deepEqual(events, [
    { name: 'model-request', stage: 'extraction', httpStatus: 500, providerCode: 'unrecognized' }
  ])
})

test('records only allowlisted transport causes without exception text', async () => {
  for (const code of ['UND_ERR_SOCKET', 'private-cause']) {
    const events = []
    const error = new Error('private-url-and-key', {
      cause: { code, message: 'private-cause-text' }
    })
    const transport = diagnosticModelTransport({
      record: (event) => events.push(event),
      transport: async () => {
        throw error
      }
    })
    await assert.rejects(
      transport(url + '/count_tokens', { body: '{}' }),
      (caught) => caught === error
    )
    assert.deepEqual(events, [
      {
        name: 'model-request',
        stage: 'count-tokens',
        result: 'transport-failed',
        ...(code === 'UND_ERR_SOCKET' ? { transportCode: code } : {})
      }
    ])
  }
})
