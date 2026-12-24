import { unrefTimer } from '../../shared/timers/unref-timer'
import { readFetchResponseTextWithinLimit } from '../../shared/network/fetch-response-body'
import { AssistantClientError, clientError, parseApiError } from './client-protocol'
import type { WorkspaceConnection } from './client-config'
import {
  DISCUSSION_MEMORY_CAPABILITY,
  LOCAL_DISPATCH_HEADER,
  RESPONSE_PARTS_HEADER,
  USER_REQUESTS_HEADER,
  MEMORY_SOURCES_HEADER
} from '@orca-cloud/project-assistant-contract'

export function createHttpTransport(config: WorkspaceConnection, request: typeof fetch = fetch) {
  async function open(input: {
    kind: 'auth' | 'api'
    path: string
    method?: string
    body?: unknown
    token?: string
    headers?: Record<string, string>
    signal: AbortSignal
    timeoutMs?: number
  }): Promise<Response> {
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(), input.timeoutMs ?? config.timeoutMs)
    unrefTimer(timer)
    try {
      const base = input.kind === 'auth' ? config.authUrl : config.apiUrl
      const response = await request(`${base}${input.path}`, {
        method: input.method ?? 'POST',
        redirect: 'error',
        credentials: 'omit',
        signal: AbortSignal.any([input.signal, deadline.signal]),
        headers: {
          ...(input.kind === 'api'
            ? {
                [MEMORY_SOURCES_HEADER]: DISCUSSION_MEMORY_CAPABILITY,
                [RESPONSE_PARTS_HEADER]: '1',
                [USER_REQUESTS_HEADER]: '1',
                [LOCAL_DISPATCH_HEADER]: '1'
              }
            : {}),
          ...(input.kind === 'auth' ? { apikey: config.anonKey } : {}),
          ...(input.token ? { Authorization: `Bearer ${input.token}` } : {}),
          ...(input.body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...input.headers
        },
        ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) })
      })
      if (!response.ok) {
        const value: unknown = await readFetchResponseTextWithinLimit(response, 64_000)
          .then((text) => JSON.parse(text))
          .catch(() => null)
        const error = input.kind === 'api' ? parseApiError(value) : undefined
        if (error) {
          throw new AssistantClientError(error)
        }
        if (
          response.status === 404 &&
          input.kind === 'api' &&
          ['/operations/getMessage', '/operations/getTurnSnapshot', '/changes'].some((suffix) =>
            input.path.endsWith(suffix)
          )
        ) {
          throw clientError(
            'unsupported-capability',
            'Source message lookup is not supported by this server'
          )
        }
        if (
          response.status === 401 ||
          (input.kind === 'auth' && !input.token && [400, 403].includes(response.status))
        ) {
          throw clientError('unauthenticated', 'Authentication required')
        }
        if (response.status === 403) {
          throw clientError('service-unavailable', 'Project assistant access denied')
        }
        throw clientError(
          'service-unavailable',
          'Project assistant request failed',
          response.status >= 500
        )
      }
      return response
    } finally {
      clearTimeout(timer)
    }
  }
  return {
    open,
    async json(input: Parameters<typeof open>[0]): Promise<unknown> {
      const response = await open({
        ...input,
        signal: AbortSignal.any([
          input.signal,
          AbortSignal.timeout(input.timeoutMs ?? config.timeoutMs)
        ])
      })
      const text = await readFetchResponseTextWithinLimit(response, 6_000_000)
      return text ? JSON.parse(text) : null
    }
  }
}
export type HttpTransport = ReturnType<typeof createHttpTransport>
