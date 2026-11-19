import { describe, expect, it } from 'vitest'
import { createMastraModelPort } from './mastra-model.js'
import { parseModelConfiguration } from './model-configuration.js'
import { countModelTokens, TOKEN_COUNTER_VERSION } from './token-counter.js'
import { providerMessages } from './model-request.js'
import { cloudSecretToolCatalog } from '../cloud-secrets/model-tools.js'
import {
  captureTransport,
  configuration,
  conversation,
  snapshot
} from './model-fixture.test-support.js'

const signal = () => new AbortController().signal

describe('provider token counter', () => {
  it('includes the actual credential tool definitions without reading or invoking credentials', async () => {
    const capture = captureTransport(() => Response.json({ input_tokens: 123 }))
    let executions = 0
    const unused = async () => {
      executions++
      throw new Error('Must not execute while counting')
    }
    const port = createMastraModelPort({
      conversation,
      configuration,
      transport: capture.transport,
      secretSession: () => ({
        projects: async () => {
          throw new Error('Unexpected GitLab search')
        },
        request: unused,
        use: unused,
        find: unused
      })
    })
    expect(await port.countTokens({ input: snapshot().input, signal: signal() })).toMatchObject({
      kind: 'ok',
      value: { tokens: 123 }
    })
    expect(capture.requests[0]?.body).toMatchObject({
      tools: cloudSecretToolCatalog(configuration.model)
    })
    expect(executions).toBe(0)
  })
  it.each(['ECONNRESET', 'UND_ERR_SOCKET'])(
    'recovers one %s without changing the counted input',
    async (code) => {
      let attempts = 0
      const capture = captureTransport(() => {
        if (++attempts === 1) throw new TypeError('private-connection-details', { cause: { code } })
        return Response.json({ input_tokens: 29 })
      })
      expect(
        await countModelTokens({
          input: snapshot().input,
          signal: signal(),
          configuration,
          transport: capture.transport
        })
      ).toMatchObject({ kind: 'ok', value: { tokens: 29 } })
      expect(capture.requests).toHaveLength(2)
      expect(capture.requests[1]).toEqual(capture.requests[0])
    }
  )

  it('stops after the second reset and does not retry unknown transport errors', async () => {
    for (const code of ['ECONNRESET', 'UNKNOWN_PRIVATE_CODE']) {
      const capture = captureTransport(() => {
        throw new TypeError('private-error', { cause: { code } })
      })
      expect(
        await countModelTokens({
          input: snapshot().input,
          signal: signal(),
          configuration,
          transport: capture.transport
        })
      ).toMatchObject({ kind: 'error', error: { code: 'model-failed' } })
      expect(capture.requests).toHaveLength(code === 'ECONNRESET' ? 2 : 1)
    }
  })

  it('cancels the reset backoff without starting another request', async () => {
    const controller = new AbortController()
    const capture = captureTransport(() => {
      setTimeout(() => controller.abort(), 10)
      throw new TypeError('private-error', { cause: { code: 'ECONNRESET' } })
    })
    expect(
      await countModelTokens({
        input: snapshot().input,
        signal: controller.signal,
        configuration,
        transport: capture.transport
      })
    ).toMatchObject({ kind: 'error', error: { code: 'cancelled' } })
    expect(capture.requests).toHaveLength(1)
  })

  it('does not extend the original request deadline while recovering a reset', async () => {
    const capture = captureTransport(() => {
      throw new TypeError('private-error', { cause: { code: 'ECONNRESET' } })
    })
    expect(
      await countModelTokens({
        input: snapshot().input,
        signal: signal(),
        configuration: { ...configuration, timeoutMs: 20 },
        transport: capture.transport
      })
    ).toMatchObject({ kind: 'error', error: { code: 'service-unavailable' } })
    expect(capture.requests).toHaveLength(1)
  })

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

  it.each([429, 503])('fails closed without retrying HTTP %s', async (status) => {
    const capture = captureTransport(() => new Response('secret', { status }))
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
