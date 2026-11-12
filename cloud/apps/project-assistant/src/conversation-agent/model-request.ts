import { z } from 'zod'
import type { Message, ModelInput } from '@orca-cloud/project-assistant-contract'

const TextBlockSchema = z.object({ type: z.literal('text'), text: z.string() }).strict()
const ProviderRequestSchema = z
  .object({
    model: z.string(),
    max_tokens: z.number(),
    system: z.array(TextBlockSchema),
    messages: z.array(
      z
        .object({
          role: z.enum(['user', 'assistant']),
          content: z.array(TextBlockSchema)
        })
        .strict()
    ),
    stream: z.literal(true).optional(),
    output_config: z
      .object({
        format: z.object({ type: z.literal('json_schema'), schema: z.record(z.unknown()) }).strict()
      })
      .strict()
      .optional()
  })
  .strict()

export function authorMessage(message: Message): ModelInput['messages'][number] {
  return {
    role: message.author.kind === 'user' ? 'user' : 'assistant',
    content: JSON.stringify({ messageId: message.id, author: message.author, text: message.text })
  }
}

export function providerMessages(
  input: ModelInput
): z.infer<typeof ProviderRequestSchema>['messages'] {
  const messages: z.infer<typeof ProviderRequestSchema>['messages'] = []
  for (const message of input.messages) {
    const previous = messages.at(-1)
    const block = { type: 'text' as const, text: message.content }
    if (previous?.role === message.role) previous.content.push(block)
    else messages.push({ role: message.role, content: [block] })
  }
  return messages
}

// Validate at the actual transport boundary, after framework/provider transformations.
export function checkedModelFetch(options: {
  input: ModelInput
  transport: typeof fetch
  abort: () => void
  format: 'text' | 'structured'
}): typeof fetch {
  const { input, transport, abort } = options
  return async (url, init) => {
    try {
      if (
        String(url) !== 'https://api.anthropic.com/v1/messages' ||
        typeof init?.body !== 'string'
      ) {
        throw new Error('Unexpected model request')
      }
      const parsed = ProviderRequestSchema.safeParse(JSON.parse(init.body))
      if (!parsed.success) throw new Error('Unexpected model request')
      const actual = parsed.data
      if (
        actual.model !== input.model ||
        actual.max_tokens !== input.maxOutputTokens ||
        JSON.stringify(actual.system) !== JSON.stringify([{ type: 'text', text: input.system }]) ||
        JSON.stringify(actual.messages) !== JSON.stringify(providerMessages(input)) ||
        (options.format === 'text'
          ? actual.stream !== true || actual.output_config !== undefined
          : actual.stream !== undefined || actual.output_config === undefined)
      ) {
        throw new Error('Model request does not match its input snapshot')
      }
      const response = await transport(url, { ...init, redirect: 'error' })
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error('Model provider rejected request')
      }
      return response
    } catch {
      abort()
      throw new Error('Model provider request failed')
    }
  }
}
