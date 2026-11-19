import { readBoundedJsonResponse } from '../http/bounded-json-response.js'
import { z } from 'zod'
import type { OfficialMemoryConfiguration } from './configuration.js'

export const CodeGraphId = z.string().min(1).max(200)
export const Repository = z
  .object({
    repositoryUrl: z
      .string()
      .max(2048)
      .url()
      .refine((value) => {
        if (!URL.canParse(value)) return false
        const url = new URL(value)
        return (
          ((url.protocol === 'https:' && !url.username) ||
            (url.protocol === 'ssh:' && url.username === 'git')) &&
          !url.password &&
          !url.search &&
          !url.hash &&
          url.pathname.length > 1 &&
          !/[\s\\]/.test(value)
        )
      }),
    branch: z
      .string()
      .min(1)
      .max(255)
      .refine(
        (value) =>
          !/^[.-]|[.\/]$|\.\.|\/\.|\/\/|@\{|[\s~^:?*\[\\\x00-\x1f\x7f]|\.lock(\/|$)/.test(value) &&
          value !== '@'
      )
  })
  .strict()
const Graph = z.object({
  code_graph_id: CodeGraphId,
  team_id: z.string(),
  repo_url: z.string(),
  branch: z.string(),
  status: z.enum(['pending', 'processing', 'ready', 'failed'])
})
export function memoryPanelUrl(config: OfficialMemoryConfiguration) {
  if (config.panelUrl) return config.panelUrl
  const url = new URL(config.knowledgeUrl)
  if (url.port !== '8424' || url.pathname !== '/') return undefined
  url.port = '8125'
  return url.origin
}

class HubAssetError extends Error {
  constructor(readonly reason: 'KNOWLEDGE_NOT_FOUND' | 'ALREADY_ALLOCATED') {
    super(reason)
  }
}

export function createCodeGraphPanel(options: {
  url: string
  config: OfficialMemoryConfiguration
  userKey: string
  teamId: string
  agentId: string
  signal: AbortSignal
  transport?: typeof fetch
}) {
  const { teamId, agentId } = options
  async function post(path: string, body: unknown) {
    const response = await (options.transport ?? fetch)(`${options.url}/api/v1/knowledge/${path}`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.any([options.signal, AbortSignal.timeout(options.config.timeoutMs)]),
      headers: {
        'content-type': 'application/json',
        'x-tdai-user-key': options.userKey,
        'x-tdai-service-id': options.config.serviceId
      },
      body: JSON.stringify(body)
    })
    if (!response.ok) {
      if (path === 'allocate' && (response.status === 404 || response.status === 409)) {
        const problem = z
          .object({ message: z.enum(['KNOWLEDGE_NOT_FOUND', 'ALREADY_ALLOCATED']) })
          .safeParse(await readBoundedJsonResponse(response, 8192))
        if (problem.success) throw new HubAssetError(problem.data.message)
      } else {
        await response.body?.cancel()
      }
      throw new Error('Memory Hub rejected the repository operation')
    }
    const envelope = await readBoundedJsonResponse(response, 1_000_000)
    return z.object({ code: z.literal(0), data: z.unknown() }).parse(envelope).data
  }
  async function assigned() {
    const { items } = z
      .object({
        items: z.array(
          z.object({
            knowledge_id: CodeGraphId,
            agent_id: z.string(),
            asset_type: z.string(),
            name: z.string()
          })
        )
      })
      .parse(await post('agent-fixed', { agent_id: agentId }))
    return items.filter((item) => item.agent_id === agentId && item.asset_type === 'code_graph')
  }
  return {
    assigned,
    async inspect(repository: z.infer<typeof Repository>, id: string | null) {
      const value = id
        ? await post('code-graph/get', { code_graph_id: id })
        : await post('code-graph/create', {
            team_id: teamId,
            repo_url: repository.repositoryUrl,
            branch: repository.branch,
            ...(repository.repositoryUrl.startsWith('ssh://') ? { provider_id: 'ssh' } : {})
          })
      const graph = Graph.parse(value)
      if (
        graph.team_id !== teamId ||
        graph.repo_url !== repository.repositoryUrl ||
        graph.branch !== repository.branch ||
        (id && graph.code_graph_id !== id)
      )
        throw new Error('Unexpected repository identity')
      return graph
    },
    async sync(id: string) {
      await post('code-graph/sync', { code_graph_id: id })
    },
    async assign(id: string) {
      if ((await assigned()).some((item) => item.knowledge_id === id)) return
      const allocate = () =>
        post('allocate', { team_id: teamId, agent_id: agentId, knowledge_id: id })
      try {
        await allocate()
      } catch (error) {
        if (!(error instanceof HubAssetError)) throw error
        if (error.reason === 'KNOWLEDGE_NOT_FOUND') {
          await post('code-graph/register-meta', { team_id: teamId, code_graph_id: id })
          await allocate()
        }
      }
      if (!(await assigned()).some((item) => item.knowledge_id === id))
        throw new Error('Unconfirmed repository assignment')
    },
    async explore(id: string, query: string) {
      if (!(await assigned()).some((item) => item.knowledge_id === id))
        return { status: 'not-assigned' }
      const result = z
        .object({ text: z.string(), isError: z.boolean().optional() })
        .parse(await post('code-graph/explore', { code_graph_id: id, query, maxFiles: 3 }))
      return result.text.length > 24000
        ? { ...result, text: result.text.slice(0, 24000), truncated: true }
        : result
    },
    async publicKey() {
      return z
        .object({
          public_key: z
            .string()
            .max(2048)
            .regex(/^ssh-(rsa|ed25519) [A-Za-z0-9+/=]+(?: [^\r\n]+)?$/)
        })
        .parse(await post('code-graph/ssh-key/ensure', { team_id: teamId }))
    }
  }
}
