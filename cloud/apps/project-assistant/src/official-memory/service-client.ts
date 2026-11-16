import { z } from 'zod'
import type { OfficialMemoryConfiguration } from './configuration.js'

const EnvelopeSchema = z.object({ code: z.number(), data: z.unknown() }).passthrough()
export function createOfficialServiceClient(
  config: OfficialMemoryConfiguration,
  transport: typeof fetch = fetch
) {
  async function request(
    service: 'core' | 'knowledge',
    path: string,
    body: unknown,
    options: {
      signal: AbortSignal
      userKey?: string
    }
  ) {
    if (!path.startsWith('/v3/')) {
      throw new Error('Invalid official operation')
    }
    const response = await transport(
      `${service === 'core' ? config.coreUrl : config.knowledgeUrl}${path}`,
      {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.any([options.signal, AbortSignal.timeout(config.timeoutMs)]),
        headers: {
          'content-type': 'application/json',
          'x-tdai-service-id': config.serviceId,
          ...(service === 'core'
            ? config.coreKey
              ? { authorization: `Bearer ${config.coreKey}` }
              : {}
            : { authorization: `Bearer ${config.knowledgeKey}` }),
          ...(service === 'core'
            ? { 'x-tdai-user-key': options.userKey ?? config.adminUserKey }
            : {})
        },
        body: JSON.stringify(body)
      }
    )
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error('Official memory operation unavailable')
    }
    const raw = await response.text()
    if (Buffer.byteLength(raw) > 2_000_000) {
      throw new Error('Official memory response exceeds limit')
    }
    const envelope = EnvelopeSchema.parse(JSON.parse(raw))
    if (![0, 200].includes(envelope.code)) {
      throw new Error('Official memory operation rejected')
    }
    return envelope.data
  }
  return {
    request,
    async health(service: 'core' | 'knowledge' | 'proxy', signal: AbortSignal) {
      const url =
        service === 'core'
          ? config.coreUrl
          : service === 'knowledge'
            ? config.knowledgeUrl
            : config.proxyUrl
      const response = await transport(`${url}/health`, {
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(config.timeoutMs)])
      })
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error('Official memory health unavailable')
      }
      return z.record(z.unknown()).parse(await response.json())
    }
  }
}
export type OfficialServiceClient = ReturnType<typeof createOfficialServiceClient>
