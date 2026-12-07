import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { ModelInput } from '@orca-cloud/project-assistant-contract'
import { CloudSecretToolResultSchema } from '@orca-cloud/project-assistant-contract'
import { cloudSecretToolCatalog } from '../cloud-secrets/model-tools.js'
import {
  ImageBlockSchema,
  providerMessages,
  type MessageImageResolver
} from './model-request.js'

const BlockSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }).strict(),
  ImageBlockSchema,
  z.object({ type: z.literal('thinking'), thinking: z.string(), signature: z.string() }).strict(),
  z.object({ type: z.literal('redacted_thinking'), data: z.string() }).strict(),
  z
    .object({ type: z.literal('tool_use'), id: z.string(), name: z.string(), input: z.unknown() })
    .strict(),
  z
    .object({
      type: z.literal('tool_result'),
      tool_use_id: z.string(),
      content: z.union([
        z.string(),
        z.array(z.object({ type: z.literal('text'), text: z.string() }).strict())
      ]),
      is_error: z.boolean().optional()
    })
    .strict()
])
type Block = z.infer<typeof BlockSchema>
const RequestSchema = z
  .object({
    model: z.string(),
    max_tokens: z.number(),
    system: z.array(z.object({ type: z.literal('text'), text: z.string() }).strict()),
    messages: z.array(
      z.object({ role: z.enum(['user', 'assistant']), content: z.array(BlockSchema) }).strict()
    ),
    tools: z.array(
      z
        .object({
          name: z.string(),
          description: z.string(),
          input_schema: z.record(z.unknown()),
          eager_input_streaming: z.literal(true)
        })
        .strict()
    ),
    tool_choice: z
      .object({ type: z.literal('auto') })
      .strict()
      .optional(),
    stream: z.literal(true)
  })
  .strict()
type Frame = { role: 'assistant'; content: Block[] }

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`
  }
  if (typeof value === 'object' && value !== null) {
    const fields = z.record(z.unknown()).parse(value)
    return `{${Object.keys(fields)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(fields[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? ''
}

function bigModelSchema(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(bigModelSchema)
  }
  if (typeof value !== 'object' || value === null) {
    return value
  }
  const fields = z.record(z.unknown()).parse(value)
  const result = Object.fromEntries(
    Object.entries(fields).map(([key, child]) => [key, bigModelSchema(child)])
  )
  const commandPattern = '^[^\\p{Cc}\\p{Cf}\\u2028\\u2029]*$'
  const executablePattern = '^\\/[^\\p{Cc}\\p{Cf}\\u2028\\u2029]*$'
  if (fields.pattern === commandPattern || fields.pattern === executablePattern) {
    if (fields.pattern === executablePattern) result.pattern = '^\\/'
    else delete result.pattern
    const description = typeof fields.description === 'string' ? `${fields.description}. ` : ''
    result.description = `${description}Server validates pattern: ${fields.pattern}`
  }
  return result
}

function observeResponse(response: Response, frames: Frame[]) {
  if (!response.body) {
    throw new Error('Missing model stream')
  }
  const decoder = new TextDecoder()
  let buffer = '',
    received = 0
  const content: Block[] = []
  const partial = new Map<number, string>()
  const transform = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength
      if (received > 2_000_000) {
        throw new Error('Model stream limit')
      }
      buffer += decoder.decode(chunk, { stream: true })
      buffer = buffer.replace(/\r\n/g, '\n')
      if (buffer.length > 1_000_000) {
        throw new Error('Model stream limit')
      }
      let end: number
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        const text = frame
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n')
        if (!text) {
          continue
        }
        const event = z
          .object({
            type: z.string(),
            index: z.number().int().min(0).max(256).optional(),
            content_block: z.unknown().optional(),
            delta: z.unknown().optional()
          })
          .passthrough()
          .parse(JSON.parse(text))
        if (event.type === 'content_block_start' && event.index !== undefined) {
          const raw = z.object({ type: z.string() }).passthrough().parse(event.content_block)
          const block = BlockSchema.parse(
            raw.type === 'thinking' ? { ...raw, signature: raw.signature ?? '' } : raw
          )
          content[event.index] = block
        } else if (event.type === 'content_block_delta' && event.index !== undefined) {
          const delta = z
            .object({
              type: z.string(),
              text: z.string().optional(),
              thinking: z.string().optional(),
              signature: z.string().optional(),
              partial_json: z.string().optional()
            })
            .passthrough()
            .parse(event.delta)
          const block = content[event.index]
          if (delta.type === 'text_delta' && block?.type === 'text') {
            block.text += delta.text ?? ''
          } else if (delta.type === 'thinking_delta' && block?.type === 'thinking') {
            block.thinking += delta.thinking ?? ''
          } else if (delta.type === 'signature_delta' && block?.type === 'thinking') {
            block.signature += delta.signature ?? ''
          } else if (delta.type === 'input_json_delta') {
            partial.set(event.index, (partial.get(event.index) ?? '') + (delta.partial_json ?? ''))
          }
        } else if (event.type === 'content_block_stop' && event.index !== undefined) {
          const block = content[event.index],
            input = partial.get(event.index)
          if (block?.type === 'tool_use' && input) {
            block.input = JSON.parse(input)
          }
        } else if (event.type === 'message_stop') {
          frames.push({
            role: 'assistant',
            content: content.filter((block) => block.type !== 'text' || block.text.length > 0)
          })
        }
      }
      controller.enqueue(chunk)
    }
  })
  return new Response(response.body.pipeThrough(transform), {
    status: response.status,
    headers: response.headers
  })
}

function flattened(messages: z.infer<typeof RequestSchema>['messages']) {
  return messages.flatMap((message) =>
    message.content
      .filter((block) => block.type !== 'text' || block.text.length > 0)
      .map((block) => ({ role: message.role, block }))
  )
}

export function checkedSecretModelFetch(options: {
  input: ModelInput
  baseUrl: string
  transport: typeof fetch
  executed:
    | { id: string; name: string; input: unknown; receipt: unknown }[]
    | (() => { id: string; name: string; input: unknown; receipt: unknown }[])
  catalog?: ReturnType<typeof cloudSecretToolCatalog>
  receiptSchema?: z.ZodType<unknown>
  timeoutMs: number
  abort: () => void
  resolveImage?: MessageImageResolver
}): typeof fetch {
  const frames: Frame[] = []
  return async (url, init) => {
    try {
      if (String(url) !== `${options.baseUrl}/messages` || typeof init?.body !== 'string') {
        throw new Error('Unexpected secret tool request')
      }
      const actual = RequestSchema.parse(JSON.parse(init.body))
      if (
        actual.model !== options.input.model ||
        actual.max_tokens !== options.input.maxOutputTokens ||
        !isDeepStrictEqual(actual.system, [{ type: 'text', text: options.input.system }]) ||
        !isDeepStrictEqual(
          actual.tools,
          options.catalog ?? cloudSecretToolCatalog(options.input.model)
        )
      ) {
        throw new Error('Model tools differ from catalog')
      }
      const expected = flattened(providerMessages(options.input, options.resolveImage))
      for (const frame of frames) {
        expected.push(...flattened([frame]))
        const results: Block[] = []
        for (const block of frame.content) {
          if (block.type !== 'tool_use') {
            continue
          }
          const call = (
            typeof options.executed === 'function' ? options.executed() : options.executed
          ).find((call) => call.id === block.id)
          if (!call || call.name !== block.name || !isDeepStrictEqual(call.input, block.input)) {
            throw new Error('Unexecuted tool call')
          }
          results.push({
            type: 'tool_result',
            tool_use_id: block.id,
            content: canonicalJson(call.receipt)
          })
        }
        expected.push(...results.map((block) => ({ role: 'user' as const, block })))
      }
      const normalized = flattened(actual.messages).map((item) => {
        if (item.block.type !== 'tool_result') {
          return item
        }
        if (item.block.is_error) {
          throw new Error('Unexpected tool error content')
        }
        const content =
          typeof item.block.content === 'string'
            ? item.block.content
            : item.block.content.map((block) => block.text).join('')
        const receipt = (options.receiptSchema ?? CloudSecretToolResultSchema).parse(
          JSON.parse(content)
        )
        return {
          role: item.role,
          block: {
            type: 'tool_result' as const,
            tool_use_id: item.block.tool_use_id,
            content: canonicalJson(receipt)
          }
        }
      })
      if (!isDeepStrictEqual(normalized, expected)) {
        throw new Error('Model continuation differs from executed transcript')
      }
      // BigModel rejects Unicode property escapes in schemas; execution still uses the full Zod schema.
      const body =
        new URL(options.baseUrl).hostname === 'open.bigmodel.cn'
          ? JSON.stringify({
              ...actual,
              tools: actual.tools.map((tool) => ({
                ...tool,
                input_schema: bigModelSchema(tool.input_schema)
              }))
            })
          : init.body
      const response = await options.transport(url, {
        ...init,
        body,
        signal: AbortSignal.any([
          ...(init.signal ? [init.signal] : []),
          AbortSignal.timeout(options.timeoutMs)
        ]),
        redirect: 'error'
      })
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error('Model rejected tools')
      }
      return observeResponse(response, frames)
    } catch {
      options.abort()
      throw new Error('Model provider request failed')
    }
  }
}
