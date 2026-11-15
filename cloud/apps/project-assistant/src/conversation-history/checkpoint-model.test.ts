import { describe, expect, it } from 'vitest'
import {
  configuration,
  conversation,
  captureTransport,
  MODEL
} from '../conversation-agent/model-fixture.test-support.js'
import { providerMessages } from '../conversation-agent/model-request.js'
import { createCheckpointModel } from './checkpoint-model.js'
import { checkpointInput } from './checkpoint-contract.js'

const content = { goal: [], progress: [], next: [], open: [], facts: [] }
const response = (reason = 'end_turn') =>
  Response.json({
    id: 'summary',
    type: 'message',
    role: 'assistant',
    model: MODEL,
    content: [{ type: 'text', text: JSON.stringify(content) }],
    stop_reason: reason,
    stop_sequence: null,
    usage: { input_tokens: 50, output_tokens: 15 }
  })
describe('checkpoint model protocol', () => {
  it('uses a separate structured task through the actual Mastra provider boundary', async () => {
    const capture = captureTransport(() => response())
    const model = createCheckpointModel({
      conversation,
      configuration,
      transport: capture.transport
    })
    const input = checkpointInput({ previous: null, events: [], model: MODEL })
    expect(await model.summarize({ input, signal: new AbortController().signal })).toEqual(content)
    expect(capture.requests).toHaveLength(1)
    expect(capture.requests[0]?.body).toMatchObject({
      model: MODEL,
      max_tokens: 2400,
      messages: providerMessages(input),
      output_config: { format: { type: 'json_schema' } }
    })
    expect(JSON.stringify(capture.requests[0]?.body)).not.toContain('cloud-secret')
  })
  it('refuses provider truncation and cancellation', async () => {
    const capture = captureTransport(() => response('max_tokens'))
    const model = createCheckpointModel({
      conversation,
      configuration,
      transport: capture.transport
    })
    const input = checkpointInput({ previous: null, events: [], model: MODEL })
    await expect(model.summarize({ input, signal: new AbortController().signal })).rejects.toThrow()
    await expect(model.summarize({ input, signal: AbortSignal.abort() })).rejects.toThrow()
    expect(capture.requests).toHaveLength(1)
  })
})
