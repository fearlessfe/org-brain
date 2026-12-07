import { z } from 'zod'
import { setTimeout } from 'node:timers/promises'
import {
  ModelInputSchema,
  type ModelInput,
  type Result
} from '@orca-cloud/project-assistant-contract'
import type { ModelConfiguration } from './model-configuration.js'
import { INVALID_MODEL_INPUT, modelError } from './model-errors.js'
import { providerMessages, type MessageImageResolver } from './model-request.js'
import type { cloudSecretToolCatalog } from '../cloud-secrets/model-tools.js'

const CountResponseSchema = z.object({
  input_tokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
})
const ConnectionResetSchema = z.object({ code: z.enum(['ECONNRESET', 'UND_ERR_SOCKET']) })
const RetryableConnectionSchema = z.union([
  ConnectionResetSchema,
  z.object({ cause: ConnectionResetSchema })
])
export const TOKEN_COUNTER_VERSION = 'anthropic-messages-count-tokens-2023-06-01'

export async function countModelTokens(options: {
  input: ModelInput
  signal: AbortSignal
  configuration: ModelConfiguration
  transport: typeof fetch
  tools?: ReturnType<typeof cloudSecretToolCatalog>
  resolveImage?: MessageImageResolver
}): Promise<Result<{ tokens: number; counterVersion: string }>> {
  const { configuration, transport } = options
  const parsed = ModelInputSchema.safeParse(options.input)
  if (!parsed.success || parsed.data.model !== configuration.model)
    return { kind: 'error', error: INVALID_MODEL_INPUT }
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(configuration.timeoutMs)])
  try {
    signal.throwIfAborted()
    const url = `${configuration.baseUrl}/messages/count_tokens`
    const request: RequestInit = {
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
        messages: providerMessages(parsed.data, options.resolveImage),
        ...(options.tools ? { tools: options.tools } : {})
      })
    }
    let response: Response
    try {
      response = await transport(url, request)
    } catch (error) {
      if (signal.aborted || !RetryableConnectionSchema.safeParse(error).success) throw error
      // Counting is read-only; reuse the original deadline and never retry a generation call.
      await setTimeout(100, undefined, { signal })
      response = await transport(url, request)
    }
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
