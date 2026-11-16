import { describe, expect, it, vi } from 'vitest'
import { createMastraModelPort } from './mastra-model.js'
import {
  configuration,
  conversation,
  snapshot,
  streamResponse,
  modelEvents
} from './model-fixture.test-support.js'

describe('Mastra final request gate', () => {
  it('audits the SDK request and preserves streaming usage and deltas', async () => {
    const requests: string[] = []
    const persist = vi.fn(async () => {
      requests.push('persist')
    })
    const transport: typeof fetch = async (url) => {
      if (String(url).endsWith('/count_tokens')) {
        requests.push('count')
        return Response.json({ input_tokens: 20 })
      }
      requests.push('provider')
      return streamResponse(modelEvents('回答'))
    }
    const port = createMastraModelPort({
      conversation,
      configuration,
      transport,
      finalRequestGate: { inputLimit: 1000, windowLimit: 10000, persist }
    })
    const saved = snapshot()
    const events = []
    for await (const event of port.stream({
      snapshot: saved,
      signal: new AbortController().signal
    }))
      events.push(event)
    expect(requests).toEqual(['count', 'persist', 'provider'])
    expect(persist).toHaveBeenCalledWith(
      saved,
      expect.objectContaining({ inputTokens: 20, outputTokens: saved.input.maxOutputTokens })
    )
    expect(events).toEqual([
      { kind: 'delta', text: '回答' },
      { kind: 'finished', reason: 'complete', usage: { inputTokens: 12, outputTokens: 2 } }
    ])
  })
  it('never reaches the provider after a rejected claim and reports model failure', async () => {
    let providerCalls = 0
    const transport: typeof fetch = async (url) => {
      if (String(url).endsWith('/count_tokens')) return Response.json({ input_tokens: 20 })
      providerCalls++
      throw new Error('Must not reach provider')
    }
    const port = createMastraModelPort({
      conversation,
      configuration,
      transport,
      finalRequestGate: {
        inputLimit: 1000,
        windowLimit: 10000,
        persist: async () => {
          throw new Error('claim cancelled')
        }
      }
    })
    const events = []
    for await (const event of port.stream({
      snapshot: snapshot(),
      signal: new AbortController().signal
    }))
      events.push(event)
    expect(providerCalls).toBe(0)
    expect(events).toEqual([
      { kind: 'error', error: expect.objectContaining({ code: 'model-failed' }) }
    ])
  })
})
