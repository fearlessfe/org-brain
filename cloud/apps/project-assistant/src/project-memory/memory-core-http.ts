import { z } from 'zod'
import type { ValidMemoryCoreConfig } from './memory-core-contract.js'

export class MemoryCoreFailure extends Error {
  constructor(
    readonly reason:
      | 'timeout'
      | 'unavailable'
      | 'unauthenticated'
      | 'invalid-source'
      | 'unsupported'
  ) {
    super(`MemoryCore ${reason}`)
  }
}

const EnvelopeSchema = z.object({ code: z.number().int(), data: z.unknown().optional() })

export function createMemoryCoreHttp(config: ValidMemoryCoreConfig) {
  return async function request(
    path:
      | '/health'
      | `/v3/conversation/${'add' | 'query' | 'search' | 'delete'}`
      | `/v3/meta/${string}`
      | `/v3/internal/orca-workspace/${'reconcile' | 'user-key'}`,
    payload: unknown,
    signal: AbortSignal,
    userKey?: string
  ): Promise<unknown> {
    const deadline = AbortSignal.timeout(config.timeoutMs)
    const combined = AbortSignal.any([signal, deadline])
    try {
      const response = await fetch(new URL(path, config.url), {
        method: payload === undefined ? 'GET' : 'POST',
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'x-tdai-service-id': config.serviceId,
          ...(userKey ? { 'x-tdai-user-key': userKey } : {}),
          'Content-Type': 'application/json'
        },
        body: payload === undefined ? undefined : JSON.stringify(payload),
        signal: combined,
        redirect: 'error'
      })
      if (response.status === 401 || response.status === 403)
        throw new MemoryCoreFailure('unauthenticated')
      if (response.status === 404 || response.status === 405)
        throw new MemoryCoreFailure('unsupported')
      if (!response.ok)
        throw new MemoryCoreFailure(response.status === 400 ? 'invalid-source' : 'unavailable')
      const body: unknown = await response.json()
      if (path === '/health') return body
      const parsed = EnvelopeSchema.safeParse(body)
      if (!parsed.success) throw new MemoryCoreFailure('unavailable')
      if (parsed.data.code === 401 || parsed.data.code === 403)
        throw new MemoryCoreFailure('unauthenticated')
      if (parsed.data.code === 400 || parsed.data.code === 422)
        throw new MemoryCoreFailure('invalid-source')
      if (parsed.data.code !== 0 || parsed.data.data === undefined)
        throw new MemoryCoreFailure('unavailable')
      return parsed.data.data
    } catch (error) {
      if (error instanceof MemoryCoreFailure) throw error
      throw new MemoryCoreFailure(deadline.aborted ? 'timeout' : 'unavailable')
    }
  }
}
export type MemoryCoreHttp = ReturnType<typeof createMemoryCoreHttp>
