import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request as httpRequest } from 'node:http'
import { test } from 'node:test'
import {
  arkDimensions,
  arkInstructions,
  arkModel,
  createArkEmbedding,
  createArkEmbeddingServer
} from './ark-embedding-bridge.mjs'

const apiKey = 'synthetic-upstream-secret'
const bridgeKey = 'synthetic-local-secret'
const vector = (value) => Array(arkDimensions).fill(value)
const payload = (input) => ({ model: arkModel, input, dimensions: arkDimensions })

async function start(t, options = {}) {
  const server = createArkEmbeddingServer({ apiKey, bridgeKey, ...options })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  })
  return (body, token = bridgeKey) =>
    fetch(`http://127.0.0.1:${server.address().port}/embeddings`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body)
    })
}

test('HTTP bridge splits independent texts and restores order after out-of-order responses', async (t) => {
  const seen = []
  let finishFirst
  const first = new Promise((resolve) => {
    finishFirst = resolve
  })
  const call = await start(t, {
    transport: async (url, options) => {
      const body = JSON.parse(options.body)
      seen.push(body)
      assert.equal(url, 'https://ark.cn-beijing.volces.com/api/v3/embeddings/multimodal')
      assert.equal(options.headers.Authorization, `Bearer ${apiKey}`)
      assert.equal(options.redirect, 'error')
      assert.equal(body.instructions, arkInstructions)
      assert.equal(body.input.length, 1)
      assert.equal(body.input[0].type, 'text')
      if (body.input[0].text === 'first') await first
      else finishFirst()
      return Response.json({ data: { embedding: vector(body.input[0].text === 'first' ? 1 : 2) } })
    }
  })
  const response = await call(payload(['first', 'second']))
  assert.equal(response.status, 200)
  const result = await response.json()
  assert.equal(seen.length, 2)
  assert.equal(result.model, arkModel)
  assert.deepEqual(
    result.data.map(({ index, embedding }) => [index, embedding[0]]),
    [
      [0, 1],
      [1, 2]
    ]
  )
})

test('invalid credentials, JSON, model, dimensions and multimodal inputs never reach upstream', async (t) => {
  const call = await start(t, {
    transport: () => {
      throw new Error('must not call upstream')
    }
  })
  assert.equal((await call(payload('text'), 'incorrect')).status, 401)
  for (const input of [
    '{',
    payload([]),
    payload([{ type: 'text', text: 'text' }]),
    { ...payload('text'), dimensions: 2048 },
    { ...payload('text'), model: 'other' },
    { ...payload('text'), encoding_format: 'base64' },
    payload(' '),
    payload('a'.repeat(8193))
  ])
    assert.equal((await call(input)).status, 400)
})

test('single-string input works without an explicit dimensions field', async () => {
  const embed = createArkEmbedding({
    apiKey,
    transport: async () => Response.json({ data: { embedding: vector(1) } })
  })
  const result = await embed({ model: arkModel, input: 'text' }, AbortSignal.timeout(1000))
  assert.equal(result.data.length, 1)
  assert.equal(result.data[0].embedding.length, arkDimensions)
})

test('wrong-shaped, wrong-dimensional and zero vectors cannot become successful embeddings', async (t) => {
  for (const data of [
    { data: [] },
    { data: { embedding: [1] } },
    { data: { embedding: vector(0) } },
    { data: { embedding: vector('1') } }
  ]) {
    const call = await start(t, { transport: async () => Response.json(data) })
    const result = await call(payload('text'))
    assert.equal(result.status, 502)
    assert.equal((await result.json()).error.code, 'invalid_embedding_response')
  }
})

test('upstream errors expose only stable codes and never return a partial batch', async (t) => {
  for (const status of [401, 429, 500]) {
    const call = await start(t, {
      transport: async () => new Response(`private-input ${apiKey}`, { status })
    })
    const result = await call(payload(['first', 'second']))
    assert.equal(result.status, status === 429 ? 429 : 502)
    const body = await result.text()
    assert.equal(body.includes('private-input'), false)
    assert.equal(body.includes(apiKey), false)
    assert.equal(body.includes('embedding":['), false)
  }
})

test('provider timeout aborts work and returns a sanitized error', async (t) => {
  let aborted = false
  const call = await start(t, {
    timeoutMs: 40,
    transport: async (_url, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener(
          'abort',
          () => {
            aborted = true
            reject(new Error(apiKey))
          },
          { once: true }
        )
      })
  })
  const response = await call(payload('text'))
  assert.equal(response.status, 504)
  assert.deepEqual(await response.json(), { error: { code: 'embedding_unavailable' } })
  assert.equal(aborted, true)
})

test('batch failures cancel sibling requests instead of returning successful fragments', async () => {
  let siblingAborted = false
  const embed = createArkEmbedding({
    apiKey,
    transport: async (_url, { body, signal }) => {
      if (JSON.parse(body).input[0].text === 'first') return new Response('secret', { status: 500 })
      return new Promise((_resolve, reject) => {
        signal.addEventListener(
          'abort',
          () => {
            siblingAborted = true
            reject(signal.reason)
          },
          { once: true }
        )
      })
    }
  })
  await assert.rejects(
    embed(payload(['first', 'second']), AbortSignal.timeout(1000)),
    /embedding_upstream_failed/
  )
  assert.equal(siblingAborted, true)
})

test('bridge credentials must be configured separately from the provider credential', () => {
  assert.throws(() => createArkEmbeddingServer({ apiKey, bridgeKey: apiKey }), /separate/)
  assert.throws(() => createArkEmbeddingServer({ apiKey: '', bridgeKey }), /Invalid Ark/)
})

test('incomplete HTTP bodies time out and release both admission slots', async (t) => {
  const server = createArkEmbeddingServer({
    apiKey,
    bridgeKey,
    timeoutMs: 50,
    transport: async () => Response.json({ data: { embedding: vector(1) } })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const url = `http://127.0.0.1:${server.address().port}/embeddings`
  await Promise.all(
    [1, 2].map(
      () =>
        new Promise((resolve, reject) => {
          const request = httpRequest(url, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridgeKey}`, 'Content-Length': '1000' }
          })
          const deadline = setTimeout(() => {
            request.destroy()
            reject(new Error('Incomplete request remained open beyond the bridge deadline'))
          }, 1000)
          request.on('error', () => {})
          request.on('close', () => {
            clearTimeout(deadline)
            resolve()
          })
          request.write('{')
        })
    )
  )
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${bridgeKey}` },
    body: JSON.stringify(payload('next request'))
  })
  assert.equal(response.status, 200)
})
