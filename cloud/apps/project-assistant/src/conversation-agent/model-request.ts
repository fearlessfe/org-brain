import { z } from 'zod'
import {
  ImageMediaTypeSchema,
  type ImageId,
  type ImageMediaType,
  type Message,
  type MessageImage,
  type ModelInput
} from '@orca-cloud/project-assistant-contract'

export type ResolvedMessageImage = {
  mediaType: ImageMediaType
  data: string
}
export type MessageImageResolver = (id: ImageId) => ResolvedMessageImage | undefined

const TextBlockSchema = z.object({ type: z.literal('text'), text: z.string() }).strict()
export const ImageBlockSchema = z
  .object({
    type: z.literal('image'),
    source: z
      .object({
        type: z.literal('base64'),
        media_type: ImageMediaTypeSchema,
        data: z.string().min(1)
      })
      .strict()
  })
  .strict()
const InputContentBlockSchema = z.discriminatedUnion('type', [TextBlockSchema, ImageBlockSchema])
const ProviderRequestSchema = z
  .object({
    model: z.string(),
    max_tokens: z.number(),
    system: z.array(TextBlockSchema),
    messages: z.array(
      z
        .object({
          role: z.enum(['user', 'assistant']),
          content: z.array(InputContentBlockSchema)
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
    content: JSON.stringify({ messageId: message.id, author: message.author, text: message.text }),
    ...(message.images?.length ? { images: message.images } : {})
  }
}

export function resolveMessageImage(
  image: MessageImage,
  resolveImage?: MessageImageResolver
): ResolvedMessageImage {
  const resolved = resolveImage?.(image.id)
  if (!resolved || resolved.mediaType !== image.mediaType) {
    throw new Error(`Missing message image: ${image.id}`)
  }
  return resolved
}

export function providerMessages(
  input: ModelInput,
  resolveImage?: MessageImageResolver
): z.infer<typeof ProviderRequestSchema>['messages'] {
  const messages: z.infer<typeof ProviderRequestSchema>['messages'] = []
  for (const message of input.messages) {
    const previous = messages.at(-1)
    const blocks: z.infer<typeof InputContentBlockSchema>[] = [
      { type: 'text' as const, text: message.content }
    ]
    if (message.role === 'user' && message.images?.length) {
      for (const image of message.images) {
        const resolved = resolveMessageImage(image, resolveImage)
        blocks.push({
          type: 'image',
          source: {
            type: 'base64',
            media_type: resolved.mediaType,
            data: resolved.data
          }
        })
      }
    }
    if (previous?.role === message.role) previous.content.push(...blocks)
    else messages.push({ role: message.role, content: blocks })
  }
  return messages
}

// Validate at the actual transport boundary, after framework/provider transformations.
export function checkedModelFetch(options: {
  input: ModelInput
  baseUrl: string
  transport: typeof fetch
  abort: () => void
  format: 'text' | 'structured'
  resolveImage?: MessageImageResolver
}): typeof fetch {
  const { input, transport, abort, resolveImage } = options
  return async (url, init) => {
    try {
      if (String(url) !== `${options.baseUrl}/messages` || typeof init?.body !== 'string') {
        throw new Error('Unexpected model request')
      }
      const parsed = ProviderRequestSchema.safeParse(JSON.parse(init.body))
      if (!parsed.success) throw new Error('Unexpected model request')
      const actual = parsed.data
      if (
        actual.model !== input.model ||
        actual.max_tokens !== input.maxOutputTokens ||
        JSON.stringify(actual.system) !== JSON.stringify([{ type: 'text', text: input.system }]) ||
        JSON.stringify(actual.messages) !== JSON.stringify(providerMessages(input, resolveImage)) ||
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
