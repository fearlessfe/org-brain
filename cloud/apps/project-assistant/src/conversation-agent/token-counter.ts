import { z } from 'zod'
import {
  ModelInputSchema,
  type ModelInput,
  type Result
} from '@orca-cloud/project-assistant-contract'
import type { ModelConfiguration } from './model-configuration.js'
import { INVALID_MODEL_INPUT, modelError } from './model-errors.js'
import { providerMessages } from './model-request.js'

const CountResponseSchema = z.object({
  input_tokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
})
export const TOKEN_COUNTER_VERSION = 'anthropic-messages-count-tokens-2023-06-01'

export async function countModelTokens(options: {
  input: ModelInput
  signal: AbortSignal
  configuration: ModelConfiguration
  transport: typeof fetch
}): Promise<Result<{ tokens: number; counterVersion: string }>> {
  const { configuration, transport } = options
  const parsed = ModelInputSchema.safeParse(options.input)
  if (!parsed.success || parsed.data.model !== configuration.model)
    return { kind: 'error', error: INVALID_MODEL_INPUT }
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(configuration.timeoutMs)])
  try {
    signal.throwIfAborted()
    const response = await transport('https://api.anthropic.com/v1/messages/count_tokens', {
      method: 'POST',
      signal,
      redirect: 'error',
      headers: {
        'content-type': 'application/json',
        'x-api-key': configuration.apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: parsed.data.model,
        system: [{ type: 'text', text: parsed.data.system }],
        messages: providerMessages(parsed.data)
      })
    })
    if (!response.ok) throw new Error('Token count failed')
    const result = CountResponseSchema.parse(await response.json())
    signal.throwIfAborted()
    return {
      kind: 'ok',
      value: { tokens: result.input_tokens, counterVersion: TOKEN_COUNTER_VERSION }
    }
  } catch {
    return { kind: 'error', error: modelError(signal, options.signal) }
  }
}
