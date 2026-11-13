const knownTypes = new Set([
  'authentication_error',
  'permission_error',
  'rate_limit_error',
  'overloaded_error',
  'invalid_request_error',
  'api_error'
])
const knownCodes = new Set(['1113'])
const finishReasons = new Set(['end_turn', 'max_tokens', 'tool_use', 'stop_sequence'])
const transportCodes = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ENOTFOUND',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET'
])

export function diagnosticModelTransport({ transport = fetch, record }) {
  return async (url, init) => {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    const stage = new URL(String(url)).pathname.endsWith('/count_tokens')
      ? 'count-tokens'
      : body?.stream === true
        ? 'answer'
        : 'extraction'
    let response
    try {
      response = await transport(url, init)
    } catch (error) {
      const event = {
        name: 'model-request',
        stage,
        result: init?.signal?.aborted ? 'aborted' : 'transport-failed'
      }
      const code = error?.cause?.code ?? error?.code
      if (transportCodes.has(code)) event.transportCode = code
      record(event)
      throw error
    }
    const event = { name: 'model-request', stage, httpStatus: response.status }
    if (stage !== 'answer' || !response.ok) {
      try {
        const payload = await response.clone().json()
        const candidate = payload?.error?.code ?? payload?.error?.type
        if (candidate !== undefined) {
          const code = String(candidate)
          event.providerCode = knownCodes.has(code) || knownTypes.has(code) ? code : 'unrecognized'
        }
        if (finishReasons.has(payload?.stop_reason)) event.finishReason = payload.stop_reason
        if (Number.isSafeInteger(payload?.usage?.input_tokens) && payload.usage.input_tokens >= 0)
          event.inputTokens = payload.usage.input_tokens
        if (Number.isSafeInteger(payload?.usage?.output_tokens) && payload.usage.output_tokens >= 0)
          event.outputTokens = payload.usage.output_tokens
        if (stage === 'extraction' && response.ok) {
          const text = payload?.content?.find((part) => part.type === 'text')?.text
          const extraction = typeof text === 'string' ? JSON.parse(text)?.result : undefined
          if (['none', 'patch'].includes(extraction?.kind)) event.extractionKind = extraction.kind
          if (['explicit', 'proposal'].includes(extraction?.disposition))
            event.disposition = extraction.disposition
        }
      } catch {
        event.diagnosticBody = 'unavailable'
      }
    }
    record(event)
    return response
  }
}
