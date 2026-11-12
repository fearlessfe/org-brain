import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createMastraModelPort } from './mastra-model.js'
import { parseModelConfiguration } from './model-configuration.js'
import { checkedModelFetch } from './model-request.js'
import {
  captureTransport,
  configuration,
  context,
  conversation,
  extractionResponse,
  message,
  snapshot
} from './model-fixture.test-support.js'

const baseUrl = 'https://open.bigmodel.cn/api/anthropic'
const model = 'glm-5.3'
const signal = () => new AbortController().signal

describe('Anthropic-compatible model endpoint', () => {
  it.each([baseUrl, `${baseUrl}/`, `${baseUrl}/v1`, `${baseUrl}/v1/`])(
    'normalizes %s to one version prefix',
    (url) => {
      expect(parseModelConfiguration({ ...configuration, baseUrl: url }).baseUrl).toBe(
        `${baseUrl}/v1`
      )
    }
  )

  it.each([
    'not a url',
    'http://example.com',
    'https://user:private-key@example.com',
    'https://example.com?api_key=private-key',
    'https://example.com#private-key'
  ])('rejects invalid endpoint configuration without exposing it', (url) => {
    expect(() => parseModelConfiguration({ ...configuration, baseUrl: url })).toThrow(
      /^Invalid project assistant model configuration$/
    )
  })

  it('routes streaming, structured extraction and token counting through the configured gateway', async () => {
    const gateway = parseModelConfiguration({ ...configuration, model, baseUrl })
    const streamCapture = captureTransport()
    const streamPort = createMastraModelPort({
      conversation,
      configuration: gateway,
      transport: streamCapture.transport
    })
    const input = snapshot()
    input.input.model = model
    const events = []
    for await (const event of streamPort.stream({ snapshot: input, signal: signal() }))
      events.push(event)
    expect(events.at(-1)).toMatchObject({ kind: 'finished', reason: 'complete' })

    const extractCapture = captureTransport(() =>
      extractionResponse({ kind: 'none', mode: { kind: 'chat' } })
    )
    const extractPort = createMastraModelPort({
      conversation,
      configuration: gateway,
      transport: extractCapture.transport
    })
    expect(
      await extractPort.extract({ message: message(), context, signal: signal() })
    ).toMatchObject({ kind: 'ok' })

    const countCapture = captureTransport(() => Response.json({ input_tokens: 29 }))
    const countPort = createMastraModelPort({
      conversation,
      configuration: gateway,
      transport: countCapture.transport
    })
    expect(await countPort.countTokens({ input: input.input, signal: signal() })).toMatchObject({
      kind: 'ok',
      value: { tokens: 29 }
    })

    for (const capture of [streamCapture, extractCapture, countCapture]) {
      expect(capture.requests).toHaveLength(1)
      expect(capture.requests[0]?.body).toMatchObject({ model })
      expect(capture.requests[0]?.headers.get('x-api-key')).toBe(configuration.apiKey)
    }
    expect(streamCapture.requests[0]?.url).toBe(`${baseUrl}/v1/messages`)
    expect(extractCapture.requests[0]?.url).toBe(`${baseUrl}/v1/messages`)
    expect(countCapture.requests[0]?.url).toBe(`${baseUrl}/v1/messages/count_tokens`)
    expect(extractCapture.requests[0]?.body).toMatchObject({
      output_config: { format: { type: 'json_schema' } }
    })
    const request = z
      .object({ system: z.array(z.object({ type: z.literal('text'), text: z.string() })) })
      .parse(extractCapture.requests[0]?.body)
    const instructions = request.system.map((block) => block.text).join('\n')
    for (const field of [
      'result',
      'disposition',
      'baseVersion',
      'patch',
      'source',
      'messageId',
      'mode'
    ]) {
      expect(instructions).toContain(`"${field}"`)
    }
    expect(instructions).toContain('without Markdown fences')
  })

  it('rejects the observed GLM patches response instead of guessing or repairing fields', async () => {
    const capture = captureTransport(() =>
      Response.json({
        id: 'msg_glm',
        type: 'message',
        role: 'assistant',
        model,
        content: [{ type: 'text', text: '```json\n{"patches": []}\n```' }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 390, output_tokens: 845 }
      })
    )
    const port = createMastraModelPort({
      conversation,
      configuration: parseModelConfiguration({ ...configuration, model, baseUrl }),
      transport: capture.transport
    })
    expect(await port.extract({ message: message(), context, signal: signal() })).toMatchObject({
      kind: 'error',
      error: { code: 'model-failed' }
    })
    expect(capture.requests).toHaveLength(1)
  })

  it('rejects requests to any endpoint other than the configured message URL', async () => {
    const capture = captureTransport()
    const guarded = checkedModelFetch({
      input: snapshot().input,
      baseUrl: `${baseUrl}/v1`,
      transport: capture.transport,
      abort: () => {},
      format: 'text'
    })
    await expect(guarded('https://api.anthropic.com/v1/messages', { body: '{}' })).rejects.toThrow(
      'Model provider request failed'
    )
    expect(capture.requests).toHaveLength(0)
  })

  it('rejects a truncated extraction even when the returned JSON matches the schema', async () => {
    const capture = captureTransport(() =>
      extractionResponse({ kind: 'none', mode: { kind: 'chat' } }, 'max_tokens')
    )
    const port = createMastraModelPort({
      conversation,
      configuration: parseModelConfiguration({ ...configuration, model, baseUrl }),
      transport: capture.transport
    })
    expect(await port.extract({ message: message(), context, signal: signal() })).toMatchObject({
      kind: 'error',
      error: { code: 'model-failed' }
    })
    expect(capture.requests).toHaveLength(1)
  })
})
