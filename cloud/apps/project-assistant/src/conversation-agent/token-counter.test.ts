import { describe, expect, it } from 'vitest'
import { createMastraModelPort } from './mastra-model.js'
import { parseModelConfiguration } from './model-configuration.js'
import { countModelTokens, TOKEN_COUNTER_VERSION } from './token-counter.js'
import { providerMessages } from './model-request.js'
import {
  captureTransport,
  configuration,
  conversation,
  snapshot
} from './model-fixture.test-support.js'

const signal = () => new AbortController().signal

describe('provider token counter', () => {
  it('counts the same provider system and message blocks as generation', async () => {
    const capture = captureTransport(() => Response.json({ input_tokens: 29 }))
    const port = createMastraModelPort({
      conversation,
      configuration,
      transport: capture.transport
    })
    const input = snapshot().input
    expect(await port.countTokens({ input, signal: signal() })).toEqual({
      kind: 'ok',
      value: { tokens: 29, counterVersion: TOKEN_COUNTER_VERSION }
    })
    expect(capture.requests[0]?.url).toBe('https://api.anthropic.com/v1/messages/count_tokens')
    expect(capture.requests[0]?.body).toEqual({
      model: input.model,
      system: [{ type: 'text', text: input.system }],
      messages: providerMessages(input)
    })
  })

  it.each([-1, 1.5, '42', Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid counts instead of estimating: %s',
    async (tokens) => {
      const capture = captureTransport(() => Response.json({ input_tokens: tokens }))
      expect(
        await countModelTokens({
          input: snapshot().input,
          signal: signal(),
          configuration,
          transport: capture.transport
        })
      ).toMatchObject({ kind: 'error', error: { code: 'model-failed' } })
    }
  )

  it('fails closed on count endpoint errors', async () => {
    const capture = captureTransport(() => new Response('secret', { status: 503 }))
    expect(
      await countModelTokens({
        input: snapshot().input,
        signal: signal(),
        configuration,
        transport: capture.transport
      })
    ).toMatchObject({ kind: 'error', error: { code: 'model-failed' } })
    expect(capture.requests).toHaveLength(1)
  })

  it('distinguishes timeout and caller cancellation', async () => {
    const transport: typeof fetch = async (_url, init) => {
      const requestSignal = init?.signal
      if (!requestSignal) throw new Error('Missing abort signal')
      return new Promise<Response>((_resolve, reject) => {
        requestSignal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
    }
    expect(
      await countModelTokens({
        input: snapshot().input,
        signal: signal(),
        configuration: { ...configuration, timeoutMs: 10 },
        transport
      })
    ).toMatchObject({
      kind: 'error',
      error: { code: 'service-unavailable', message: 'Model request timed out' }
    })
    const controller = new AbortController()
    controller.abort()
    expect(
      await countModelTokens({
        input: snapshot().input,
        signal: controller.signal,
        configuration,
        transport
      })
    ).toMatchObject({ kind: 'error', error: { code: 'cancelled' } })
  })

  it('does not disclose invalid configuration values', () => {
    expect(() =>
      parseModelConfiguration({ apiKey: 'private-key', model: '', timeoutMs: -1 })
    ).toThrow('Invalid project assistant model configuration')
    expect(() =>
      parseModelConfiguration({ apiKey: 'private-key', model: '', timeoutMs: -1 })
    ).not.toThrow('private-key')
  })
})
