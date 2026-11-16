import {
  ContextVersionSchema,
  ConversationSchema,
  MessageSchema,
  ModelInputSchema,
  SnapshotSchema
} from '@orca-cloud/project-assistant-contract'
import { authorMessage } from './model-request.js'
import { parseModelConfiguration } from './model-configuration.js'

export const MODEL = 'claude-sonnet-4-5-20250929'
export const SUBJECT = '11111111-1111-4111-8111-111111111111'
export const SECOND_SUBJECT = '22222222-2222-4222-8222-222222222222'
const PROJECT = '33333333-3333-4333-8333-333333333333'
const CONVERSATION = '44444444-4444-4444-8444-444444444444'
export const MESSAGE = '55555555-5555-4555-8555-555555555555'
export const conversation = ConversationSchema.parse({
  id: CONVERSATION,
  projectId: PROJECT,
  title: 'Fixture conversation',
  threadId: `project-assistant:thread:${CONVERSATION}`,
  resourceId: `project-assistant:conversation:${CONVERSATION}`,
  createdAt: '2026-11-12T00:00:00Z'
})
export const configuration = parseModelConfiguration({ apiKey: 'fixture-secret', model: MODEL })
export const context = ContextVersionSchema.parse({
  projectId: PROJECT,
  version: 0,
  entries: [],
  actor: SUBJECT,
  createdAt: '2026-11-12T00:00:00Z',
  change: { kind: 'initial' }
})
export function message(subject = SUBJECT, text = '新背景') {
  return MessageSchema.parse({
    id: MESSAGE,
    conversationId: CONVERSATION,
    turnId: '66666666-6666-4666-8666-666666666666',
    author: { kind: 'user', subject },
    text,
    sequence: 1,
    createdAt: '2026-11-12T00:00:00Z'
  })
}
export function snapshot(subject = SUBJECT, text = '新背景') {
  const currentMessage = message(subject, text)
  return SnapshotSchema.parse({
    id: '77777777-7777-4777-8777-777777777777',
    subject,
    projectId: PROJECT,
    attemptId: '88888888-8888-4888-8888-888888888888',
    context,
    memory: { kind: 'degraded', reason: 'unverified', records: [] },
    history: [],
    currentMessage,
    plan: null,
    input: ModelInputSchema.parse({
      provider: 'anthropic',
      model: MODEL,
      templateVersion: 'fixture-v1',
      system: 'Use only the current project context.',
      messages: [authorMessage(currentMessage)],
      maxOutputTokens: 100
    }),
    inputFingerprint: 'a'.repeat(64),
    budget: {
      inputTokens: 24_000,
      contextTokens: 12_000,
      countedInputTokens: 12,
      counterVersion: 'fixture-v1'
    }
  })
}
export function modelEvents(text: string, reason = 'end_turn') {
  return [
    {
      type: 'message_start',
      message: {
        id: 'msg_fixture',
        type: 'message',
        role: 'assistant',
        model: MODEL,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 12, output_tokens: 0 }
      }
    },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: reason, stop_sequence: null },
      usage: { output_tokens: 2 }
    },
    { type: 'message_stop' }
  ]
}
export function streamResponse(
  events: Array<{ type: string; [key: string]: unknown }> = modelEvents('回答')
) {
  return new Response(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
    {
      headers: { 'content-type': 'text/event-stream' }
    }
  )
}
export function captureTransport(response: () => Response = () => streamResponse()) {
  const requests: { url: string; body: unknown; headers: Headers }[] = []
  const transport: typeof fetch = async (url, init) => {
    if (typeof init?.body !== 'string') throw new Error('Expected JSON request')
    requests.push({
      url: String(url),
      body: JSON.parse(init.body),
      headers: new Headers(init.headers)
    })
    return response()
  }
  return { requests, transport }
}

export function extractionResponse(result: unknown, reason = 'end_turn') {
  return Response.json({
    id: 'msg_fixture',
    type: 'message',
    role: 'assistant',
    model: MODEL,
    content: [{ type: 'text', text: JSON.stringify({ result }) }],
    stop_reason: reason,
    stop_sequence: null,
    usage: { input_tokens: 12, output_tokens: 2 }
  })
}

export function modelToolEvents(name: string, input: unknown) {
  const base = modelEvents('')
  return [
    ...base.slice(0, 1),
    {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'tool_use', id: 'call_user_1', name, input: {} }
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
  ]
}
