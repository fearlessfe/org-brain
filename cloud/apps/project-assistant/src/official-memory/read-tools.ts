import { readBoundedJsonResponse } from '../http/bounded-json-response.js'
import { createTool } from '@mastra/core/tools'
import { z } from 'zod'
import { providerToolSchema } from '../conversation-agent/provider-tool-schema.js'
import type { OfficialMemoryConfiguration } from './configuration.js'
import type { TencentBinding } from './workspace-identity.js'

const Search = z
  .object({ query: z.string().min(1).max(2048), limit: z.number().int().min(1).max(10).optional() })
  .strict()
const Scene = z.object({ path: z.string().min(1).max(1024) }).strict()
export const TencentReadResultSchema = z
  .object({ kind: z.literal('tencent-memory'), data: z.unknown() })
  .strict()
const catalog = [
  {
    name: 'tdai_memory_search',
    path: '/atomic/search',
    schema: Search,
    description:
      'Search the official TencentDB long-term memories for facts from earlier conversations. Use this API tool directly instead of printing or executing Bash/curl memory commands.'
  },
  {
    name: 'tdai_conversation_search',
    path: '/conversation/search',
    schema: Search,
    description:
      'Search original conversations in the official TencentDB memory service. Use this API tool directly instead of Bash/curl.'
  },
  {
    name: 'tdai_read_scene',
    path: '/scenario/read',
    schema: Scene,
    description:
      'Read an official TencentDB scene by its path from the memory index. Use this API tool directly instead of Bash/curl.'
  }
] as const

export function tencentReadToolCatalog(model: string) {
  return catalog.map((tool) => ({
    name: tool.name,
    description: tool.description,
    eager_input_streaming: true as const,
    input_schema: providerToolSchema(tool.schema, model)
  }))
}

export async function readTencentConversation(options: {
  config: OfficialMemoryConfiguration
  binding: Pick<TencentBinding, 'userKey' | 'conversationId'>
  signal: AbortSignal
  query: string
}) {
  return requestTencentRead(catalog[1], { query: options.query, limit: 10 }, options)
}

export function createTencentReadTools(options: {
  config: OfficialMemoryConfiguration
  binding: TencentBinding
  signal: AbortSignal
  visibleRecall: (data: unknown) => Promise<unknown>
  transport?: typeof fetch
}) {
  const executed: Array<{
    id: string
    name: string
    input: unknown
    receipt: z.infer<typeof TencentReadResultSchema>
  }> = []
  async function read(tool: (typeof catalog)[number], input: unknown, id: string | undefined) {
    if (!id || executed.some((call) => call.id === id))
      throw new Error('Invalid memory tool invocation')
    const raw = await requestTencentRead(tool, input, options)
    const receipt = { kind: raw.kind, data: await options.visibleRecall(raw.data) }
    executed.push({ id, name: tool.name, input, receipt })
    return receipt
  }
  return {
    executed,
    tools: {
      tdai_memory_search: createTool({
        id: catalog[0].name,
        description: catalog[0].description,
        inputSchema: Search,
        outputSchema: TencentReadResultSchema,
        execute: (input, context) => read(catalog[0], input, context.agent?.toolCallId)
      }),
      tdai_conversation_search: createTool({
        id: catalog[1].name,
        description: catalog[1].description,
        inputSchema: Search,
        outputSchema: TencentReadResultSchema,
        execute: (input, context) => read(catalog[1], input, context.agent?.toolCallId)
      }),
      tdai_read_scene: createTool({
        id: catalog[2].name,
        description: catalog[2].description,
        inputSchema: Scene,
        outputSchema: TencentReadResultSchema,
        execute: (input, context) => read(catalog[2], input, context.agent?.toolCallId)
      })
    }
  }
}

async function requestTencentRead(
  tool: (typeof catalog)[number],
  input: unknown,
  options: {
    config: OfficialMemoryConfiguration
    binding: Pick<TencentBinding, 'userKey' | 'conversationId'>
    signal: AbortSignal
    transport?: typeof fetch
  }
) {
  options.signal.throwIfAborted()
  const response = await (options.transport ?? fetch)(
    `${options.config.proxyUrl}/memory-bridge/v3${tool.path}`,
    {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.any([options.signal, AbortSignal.timeout(options.config.timeoutMs)]),
      headers: {
        'content-type': 'application/json',
        'x-api-key': options.binding.userKey,
        'x-conversation-id': options.binding.conversationId,
        'x-tdai-service-id': options.config.serviceId
      },
      body: JSON.stringify(tool.schema.parse(input))
    }
  )
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new Error('Official memory read unavailable')
  }
  const envelope = z
    .object({ code: z.literal(0), data: z.unknown() })
    .parse(await readBoundedJsonResponse(response, 256_000))
  return TencentReadResultSchema.parse({ kind: 'tencent-memory', data: envelope.data })
}
