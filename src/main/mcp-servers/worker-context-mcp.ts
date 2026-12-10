// The context a dispatch grants the worker that runs it: one read-only MCP server and the token it
// presents. It rides a launch beside Orca's tool servers but outside the relay, so the agent stays
// keepable, and it is written to no config file.
import type {
  McpHttpServerConfig,
  Options as ClaudeAgentSdkOptions
} from '@anthropic-ai/claude-agent-sdk'

/** Names the token in the agent's environment; Claude's server entry only references it. */
export const WORKER_CONTEXT_TOKEN_ENV = 'ORCA_CONTEXT_TOKEN'

/** The context server's tools, as Claude names them; the read-only worker's only MCP tools. */
export const WORKER_CONTEXT_TOOL_NAMES: readonly string[] = [
  'mcp__orca_task__get_task_context',
  'mcp__orca_task__search_project_context',
  'mcp__orca_task__read_context_source'
]

export type WorkerContextMcp = {
  name: string
  url: string
  token: string
}

/** The context a dispatch grants: the orca_task server at `url`, authenticated by `token`. */
export function workerContextMcp(url: string, token: string): WorkerContextMcp {
  return { name: 'orca_task', url, token }
}

/** Claude's entry: its config names the variable, which it expands from its environment. */
export function claudeWorkerContextServer(
  context: WorkerContextMcp
): [string, McpHttpServerConfig] {
  return [
    context.name,
    {
      type: 'http',
      url: context.url,
      headers: { authorization: `Bearer \${${WORKER_CONTEXT_TOKEN_ENV}}` }
    }
  ]
}

/** Claude's launch options carrying `context` beside the session's own servers; none without one. */
export function claudeWorkerContextOptions(
  servers: ClaudeAgentSdkOptions['mcpServers'],
  context: WorkerContextMcp | null,
  delivery: NonNullable<ClaudeAgentSdkOptions['mcpServersDelivery']>
): Pick<ClaudeAgentSdkOptions, 'mcpServers' | 'mcpServersDelivery'> {
  if (!context) {
    return {}
  }
  return {
    mcpServers: { ...servers, ...Object.fromEntries([claudeWorkerContextServer(context)]) },
    mcpServersDelivery: delivery
  }
}

/** Codex's thread config: a thread's own, so threads on one shared app-server carry different tokens. */
export function codexWorkerContextThreadConfig(context: WorkerContextMcp): Record<string, unknown> {
  return {
    [`mcp_servers.${context.name}.url`]: context.url,
    [`mcp_servers.${context.name}.http_headers`]: { authorization: `Bearer ${context.token}` }
  }
}

/** `env` carrying `context`'s token, or none when the session has no context. */
export function withWorkerContextToken(
  env: Readonly<Record<string, string>>,
  context: WorkerContextMcp | null
): Record<string, string> {
  const next = { ...env }
  if (context) {
    next[WORKER_CONTEXT_TOKEN_ENV] = context.token
  } else {
    delete next[WORKER_CONTEXT_TOKEN_ENV]
  }
  return next
}
