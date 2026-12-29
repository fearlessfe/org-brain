import { expect, it } from 'vitest'
import { createMastraModelPort } from '../conversation-agent/mastra-model.js'
import {
  configuration,
  conversation,
  message,
  snapshot,
  captureTransport,
  modelEvents,
  streamResponse
} from '../conversation-agent/model-fixture.test-support.js'
import { officialConfig } from './official-fixture.test-support.js'
import { createTencentReadTools } from './read-tools.js'

it('executes the official read API with server-bound identity and continues from its result', async () => {
  let step = 0
  const input = { query: 'release convention' }
  const capture = captureTransport(() =>
    ++step === 1
      ? streamResponse([
          ...modelEvents('').slice(0, 1),
          {
            type: 'content_block_start',
            index: 0,
            content_block: {
              type: 'tool_use',
              id: 'memory-read',
              name: 'tdai_memory_search',
              input: {}
            }
          },
          {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) }
          },
          { type: 'content_block_stop', index: 0 },
          {
            type: 'message_delta',
            delta: { stop_reason: 'tool_use', stop_sequence: null },
            usage: { output_tokens: 4 }
          },
          { type: 'message_stop' }
        ])
      : streamResponse(modelEvents('CEDAR means release regression.'))
  )
  const reads: Array<{ url: string; headers: Headers; body: unknown }> = []
  const port = createMastraModelPort({
    conversation,
    configuration,
    transport: capture.transport,
    readTools: (signal) =>
      createTencentReadTools({
        config: officialConfig,
        visibleRecall: async () => ({
          messages: [{ messageId: message().id, text: 'CEDAR means release regression.' }],
          entries: []
        }),
        signal,
        binding: {
          userKey: 'private-normal-user-key',
          teamId: 'team',
          agentId: 'agent',
          taskId: 'task',
          conversationId: conversation.id
        },
        transport: async (url, init) => {
          reads.push({
            url: String(url),
            headers: new Headers(init?.headers),
            body: JSON.parse(String(init?.body))
          })
          return Response.json({
            code: 0,
            data: {
              items: [
                { content: 'CEDAR means release regression.' },
                { content: 'Private response metadata.' }
              ]
            }
          })
        }
      })
  })
  const events = []
  for await (const event of port.stream({
    snapshot: snapshot(),
    signal: new AbortController().signal
  }))
    events.push(event)
  expect(events.at(-1)).toMatchObject({ kind: 'finished', reason: 'complete' })
  expect(reads).toHaveLength(1)
  expect(reads[0]?.url).toBe('http://proxy:8096/memory-bridge/v3/atomic/search')
  expect(reads[0]?.headers.get('x-conversation-id')).toBe(conversation.id)
  expect(reads[0]?.headers.get('x-api-key')).toBe('private-normal-user-key')
  expect(reads[0]?.body).toEqual(input)
  expect(capture.requests).toHaveLength(2)
  expect(JSON.stringify(capture.requests[1]?.body)).toContain('CEDAR means release regression.')
  expect(JSON.stringify(capture.requests[1]?.body)).not.toContain('Private response metadata.')
  expect(JSON.stringify(capture.requests)).not.toContain('private-normal-user-key')
})
