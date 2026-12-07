import { z } from 'zod'

const FinalRequestSchema = z
  .object({
    model: z.string().min(1),
    max_tokens: z.number().int().positive(),
    system: z.unknown().optional(),
    messages: z.array(z.unknown()).min(1),
    tools: z.array(z.unknown()).optional(),
    stream: z.boolean().optional()
  })
  .passthrough()

export type FinalRequestReceipt = {
  body: string
  inputTokens: number
  outputTokens: number
}

// Wrap the last transport, after SDK schema transformations and continuation validation.
export function finalRequestTransport(options: {
  baseUrl: string
  apiKey: string
  model: string
  inputLimit: number
  windowLimit: number
  timeoutMs: number
  transport: typeof fetch
  authorizeAndPersist: (receipt: FinalRequestReceipt) => Promise<void>
}): typeof fetch {
  return async (url, init) => {
    if (String(url) !== `${options.baseUrl}/messages` || typeof init?.body !== 'string') {
      throw new Error('Unexpected final request')
    }
    const body = init.body
    if (Buffer.byteLength(body) > 24_000_000) {
      throw new Error('Final request exceeds storage limit')
    }
    const request = FinalRequestSchema.parse(JSON.parse(body))
    if (request.model !== options.model) {
      throw new Error('Unexpected final model')
    }
    const signal = AbortSignal.any([
      ...(init.signal ? [init.signal] : []),
      AbortSignal.timeout(options.timeoutMs)
    ])
    signal.throwIfAborted()
    // Preserve every provider extension, including tools, thinking and structured-output schemas.
    const { max_tokens: outputTokens, stream: _, ...countBody } = request
    const count = await options.transport(`${options.baseUrl}/messages/count_tokens`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': options.apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify(countBody),
      redirect: 'error',
      signal
    })
    if (!count.ok) {
      await count.body?.cancel()
      throw new Error('Final request token count unavailable')
    }
    const { input_tokens: inputTokens } = z
      .object({
        input_tokens: z.number().int().nonnegative().safe()
      })
      .parse(await count.json())
    if (inputTokens > options.inputLimit || inputTokens + outputTokens > options.windowLimit) {
      throw new Error('Final request exceeds token budget')
    }
    signal.throwIfAborted()
    await options.authorizeAndPersist({ body, inputTokens, outputTokens })
    signal.throwIfAborted()
    return options.transport(url, { ...init, body, signal, redirect: 'error' })
  }
}
