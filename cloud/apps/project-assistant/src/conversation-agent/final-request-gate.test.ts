import { describe, expect, it, vi } from 'vitest'
import { finalRequestTransport } from './final-request-gate.js'

const baseUrl = 'https://provider.example/v1'
const initial = {
  model: 'model',
  max_tokens: 100,
  system: [{ type: 'text', text: 'background' }],
  messages: [{ role: 'user', content: [{ type: 'text', text: 'question' }] }],
  stream: true,
  tools: [{ name: 'read_memory', input_schema: { type: 'object' } }]
}
function fixture(
  overrides: {
    count?: unknown
    countStatus?: number
    inputLimit?: number
    windowLimit?: number
  } = {}
) {
  const order: string[] = []
  const requests: { url: string; body: string }[] = []
  const persist = vi.fn(async () => {
    order.push('persist')
  })
  const transport: typeof fetch = async (url, init) => {
    requests.push({ url: String(url), body: String(init?.body) })
    if (String(url).endsWith('/count_tokens')) {
      order.push('count')
      return Response.json(overrides.count ?? { input_tokens: 20 }, {
        status: overrides.countStatus ?? 200
      })
    }
    order.push('forward')
    return Response.json({ ok: true })
  }
  return {
    requests,
    order,
    persist,
    send: finalRequestTransport({
      baseUrl,
      apiKey: 'provider-key',
      model: 'model',
      transport,
      inputLimit: overrides.inputLimit ?? 1000,
      windowLimit: overrides.windowLimit ?? 1100,
      timeoutMs: 1000,
      authorizeAndPersist: persist
    })
  }
}

describe('synchronous final provider request gate', () => {
  it('persists exact bytes before forwarding and counts tools and provider extensions', async () => {
    const f = fixture()
    const request = {
      ...initial,
      output_config: { format: { type: 'json_schema', schema: { description: 'schema tokens' } } }
    }
    const body = JSON.stringify(request, null, 2)
    await f.send(`${baseUrl}/messages`, { method: 'POST', body })
    expect(f.order).toEqual(['count', 'persist', 'forward'])
    expect(f.persist).toHaveBeenCalledWith({ body, inputTokens: 20, outputTokens: 100 })
    expect(f.requests[1]?.body).toBe(body)
    const { max_tokens: _, stream: __, ...countBody } = request
    expect(JSON.parse(f.requests[0]?.body ?? '')).toEqual(countBody)
  })
  it('recounts and persists initial, continuation and retry attempts independently', async () => {
    const f = fixture()
    const continuation = {
      ...initial,
      messages: [
        ...initial.messages,
        {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'call', name: 'read_memory', input: {} }]
        },
        {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'call', content: 'memory receipt' }]
        }
      ]
    }
    for (const request of [initial, continuation, continuation])
      await f.send(`${baseUrl}/messages`, { method: 'POST', body: JSON.stringify(request) })
    expect(f.order).toEqual(Array.from({ length: 3 }, () => ['count', 'persist', 'forward']).flat())
    expect(f.persist).toHaveBeenCalledTimes(3)
    expect(JSON.parse(f.requests[2]?.body ?? '').messages).toEqual(continuation.messages)
  })
  it.each([
    { count: { input_tokens: 1001 } },
    { count: { input_tokens: 100 }, windowLimit: 199 },
    { count: { input_tokens: -1 } },
    { count: { input_tokens: 1.5 } },
    { count: {} },
    { countStatus: 503 }
  ])('never forwards when counting or budgeting fails: %j', async (options) => {
    const f = fixture(options)
    await expect(f.send(`${baseUrl}/messages`, { body: JSON.stringify(initial) })).rejects.toThrow()
    expect(f.persist).not.toHaveBeenCalled()
    expect(f.order).not.toContain('forward')
  })
  it('fails closed when durable persistence or current authorization fails', async () => {
    const f = fixture()
    f.persist.mockRejectedValueOnce(new Error('revoked'))
    await expect(f.send(`${baseUrl}/messages`, { body: JSON.stringify(initial) })).rejects.toThrow(
      'revoked'
    )
    expect(f.order).not.toContain('forward')
  })
  it('does not forward if cancelled during the synchronous gate', async () => {
    const f = fixture(),
      controller = new AbortController()
    f.persist.mockImplementationOnce(async () => {
      controller.abort()
    })
    await expect(
      f.send(`${baseUrl}/messages`, { body: JSON.stringify(initial), signal: controller.signal })
    ).rejects.toThrow()
    expect(f.order).not.toContain('forward')
  })
  it.each([
    { url: `${baseUrl}/messages?escape=1`, body: JSON.stringify(initial) },
    { url: `${baseUrl}/messages`, body: JSON.stringify({ ...initial, model: 'other' }) },
    { url: `${baseUrl}/messages`, body: '{}' },
    { url: `${baseUrl}/messages`, body: 'invalid' }
  ])('rejects unexpected requests before outbound operations: %j', async ({ url, body }) => {
    const f = fixture()
    await expect(f.send(url, { body })).rejects.toThrow()
    expect(f.requests).toEqual([])
  })
})
