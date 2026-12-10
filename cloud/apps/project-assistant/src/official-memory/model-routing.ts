import { createTencentReadTools } from './read-tools.js'
import type { ModelPort } from '../ports/model.js'
import { createMastraModelPort } from '../conversation-agent/mastra-model.js'
import type { OfficialMemoryConfiguration } from './configuration.js'
import type { TencentBinding } from './workspace-identity.js'

export function createOfficialModelPort(
  options: Parameters<typeof createMastraModelPort>[0] & {
    officialConfig: OfficialMemoryConfiguration
    visibleRecall: (data: unknown) => Promise<unknown>
    binding: () => TencentBinding | undefined
    isolateLocalDispatchRouting?: boolean
  }
): ModelPort {
  const readTools = options.isolateLocalDispatchRouting
    ? undefined
    : (signal: AbortSignal) => {
        const binding = options.binding()
        if (!binding) throw new Error('Tencent memory identity required')
        return createTencentReadTools({
          config: options.officialConfig,
          binding,
          visibleRecall: options.visibleRecall,
          signal,
          transport: options.transport
        })
      }
  const auxiliary = createMastraModelPort({ ...options, ...(readTools ? { readTools } : {}) })
  return {
    extract: auxiliary.extract,
    countTokens: auxiliary.countTokens,
    stream(request) {
      const binding = options.binding()
      if (!binding) throw new Error('Tencent memory identity required')
      const transport: typeof fetch = async (url, init) => {
        const base = options.configuration.baseUrl
        const path =
          String(url) === `${base}/messages`
            ? '/messages'
            : String(url) === `${base}/messages/count_tokens`
              ? '/messages/count_tokens'
              : null
        if (!path) throw new Error('Unexpected Tencent Proxy request')
        const headers = new Headers(init?.headers)
        headers.delete('authorization')
        headers.set('x-api-key', binding.userKey)
        headers.set('x-conversation-id', binding.conversationId)
        headers.set('x-team-id', binding.teamId)
        headers.set('x-agent-id', binding.agentId)
        headers.set('x-task-id', binding.taskId)
        return (options.transport ?? fetch)(
          `${options.officialConfig.proxyUrl}/claude-code/${encodeURIComponent(options.officialConfig.serviceId)}/v1${path}`,
          {
            ...init,
            headers,
            redirect: 'error'
          }
        )
      }
      return createMastraModelPort({
        ...options,
        transport,
        ...(readTools ? { readTools } : {})
      }).stream(request)
    }
  }
}
