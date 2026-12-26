import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { spawnProcess } from '@orca/process-host'
import type { StartNativeLocalDispatchInput } from '../shared/project-assistant-host/local-dispatch-executor-types'
import type { CliDispatchAgentProcess } from './project-worker-dispatch-record'

export {
  buildInitialCliDispatchRecord,
  buildSettledCliDispatchRecord,
  CliDispatchRecordSchema,
  cleanupEphemeralArtifacts,
  defaultRunGit,
  parseShortStat,
  readSummaryOutput,
  toCliDispatchSnapshot,
  verifyModifyHeadUnchanged,
  writeCliDispatchRecordSync,
  type CliDispatchAgentProcess,
  type CliDispatchRecord,
  type CliRunGit
} from './project-worker-dispatch-record'

export {
  captureCliPidCreationTime,
  isCliPidAlive,
  isCliProcessGroupAlive,
  terminateOrphanCliPid
} from './project-worker-dispatch-termination'

const SAFE_READ_ONLY_ENV_KEYS = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'LANG',
  'LC_ALL',
  'TERM',
  'TMPDIR',
  'TEMP',
  'TMP',
  'SHELL',
  'SYSTEMROOT',
  'COMSPEC',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'XDG_CONFIG_HOME',
  'XDG_CACHE_HOME',
  'XDG_DATA_HOME',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'CODEX_HOME',
  'CLAUDE_CONFIG_DIR'
])

const DELIVERY_CREDENTIAL_ENV_KEYS = [
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GIT_ASKPASS',
  'SSH_ASKPASS',
  'GIT_CREDENTIAL_HELPER'
]

const CLAUDE_CONTEXT_MCP_TOOLS = [
  'mcp__orca_task__get_task_context',
  'mcp__orca_task__search_project_context',
  'mcp__orca_task__read_context_source'
]

export function buildIsolatedMcpConfigJson(input: {
  contextMcpEndpoint?: string | null
  contextToken?: string | null
}): string {
  if (!input.contextMcpEndpoint || !input.contextToken) {
    return JSON.stringify({ mcpServers: {} })
  }
  return JSON.stringify({
    mcpServers: {
      orca_task: {
        type: 'http',
        url: input.contextMcpEndpoint,
        headers: {
          Authorization: `Bearer ${input.contextToken}`
        }
      }
    }
  })
}

export function buildCliAgentInvocation(input: {
  agent: StartNativeLocalDispatchInput['agent']
  executionPolicy: StartNativeLocalDispatchInput['executionPolicy']
  taskPrompt: string
  outputFile: string
  taskSession?: string
  mcpConfigFile?: string | null
  contextMcpEndpoint?: string | null
  hasContextToken?: boolean
  hooksTrusted?: boolean
}): { program: string; args: string[] } {
  const codexContextArgs =
    input.contextMcpEndpoint && input.hasContextToken
      ? [
          '-c',
          `mcp_servers.orca_task.url=${JSON.stringify(input.contextMcpEndpoint)}`,
          '-c',
          'mcp_servers.orca_task.bearer_token_env_var="ORCA_CONTEXT_TOKEN"'
        ]
      : []

  if (input.executionPolicy === 'read-only') {
    if (input.agent === 'codex') {
      return {
        program: 'codex',
        args: [
          'exec',
          '--sandbox',
          'read-only',
          '--skip-git-repo-check',
          '-c',
          'mcp_servers={}',
          ...codexContextArgs,
          ...(input.taskSession
            ? [
                '-c',
                `mcp_servers.orca_task.url=${JSON.stringify(input.taskSession)}`,
                '-c',
                'mcp_servers.orca_task.required=true'
              ]
            : []),
          '--output-last-message',
          input.outputFile,
          '--',
          input.taskPrompt
        ]
      }
    }
    if (input.agent === 'claude') {
      return {
        program: 'claude',
        args: [
          '-p',
          '--strict-mcp-config',
          ...(input.taskSession
            ? [
                '--mcp-config',
                JSON.stringify({
                  mcpServers: { orca_task: { type: 'http', url: input.taskSession } }
                })
              ]
            : input.mcpConfigFile
              ? ['--mcp-config', input.mcpConfigFile]
              : []),
          '--settings',
          '{"disableAllHooks":true}',
          '--permission-mode',
          'plan',
          '--tools',
          'Read,Glob,Grep',
          ...(input.taskSession || (input.hasContextToken && input.mcpConfigFile)
            ? ['--allowedTools', ...CLAUDE_CONTEXT_MCP_TOOLS]
            : []),
          '--',
          input.taskPrompt
        ]
      }
    }
    throw new Error(
      `Read-only execution policy refuses unsupported agent "${input.agent}" on headless CLI host (fail-closed).`
    )
  }
  if (input.agent === 'codex') {
    return {
      program: 'codex',
      args: [
        'exec',
        '--sandbox',
        'workspace-write',
        '--skip-git-repo-check',
        '-c',
        'mcp_servers={}',
        ...codexContextArgs,
        '--output-last-message',
        input.outputFile,
        '--',
        input.taskPrompt
      ]
    }
  }
  if (input.agent === 'claude') {
    return {
      program: 'claude',
      args: [
        '-p',
        ...(input.mcpConfigFile
          ? ['--strict-mcp-config', '--mcp-config', input.mcpConfigFile]
          : []),
        // Repo-level .claude/settings.json hooks must not run for an untrusted repository.
        ...(input.hooksTrusted !== true ? ['--settings', '{"disableAllHooks":true}'] : []),
        ...(input.hasContextToken && input.mcpConfigFile
          ? ['--allowedTools', ...CLAUDE_CONTEXT_MCP_TOOLS]
          : []),
        '--permission-mode',
        'acceptEdits',
        '--',
        input.taskPrompt
      ]
    }
  }
  if (input.agent === 'kimi') {
    return {
      program: 'kimi',
      args: [`--prompt=${input.taskPrompt}`]
    }
  }
  throw new Error(`Unsupported agent "${input.agent}" for headless CLI local dispatch.`)
}

export function buildCliAgentEnv(
  executionPolicy: StartNativeLocalDispatchInput['executionPolicy'],
  contextToken?: string | null
): NodeJS.ProcessEnv {
  if (executionPolicy === 'read-only') {
    const filtered: NodeJS.ProcessEnv = { GIT_TERMINAL_PROMPT: '0' }
    for (const key of SAFE_READ_ONLY_ENV_KEYS) {
      if (process.env[key] !== undefined) {
        filtered[key] = process.env[key]
      }
    }
    if (contextToken) {
      filtered.ORCA_CONTEXT_TOKEN = contextToken
    }
    return filtered
  }
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  for (const key of DELIVERY_CREDENTIAL_ENV_KEYS) {
    delete env[key]
  }
  if (contextToken) {
    env.ORCA_CONTEXT_TOKEN = contextToken
  } else {
    delete env.ORCA_CONTEXT_TOKEN
  }
  return env
}

export function defaultSpawnCliAgent(input: {
  temporaryCommand?: { program: string; env: NodeJS.ProcessEnv }
  agent: StartNativeLocalDispatchInput['agent']
  executionPolicy: StartNativeLocalDispatchInput['executionPolicy']
  worktreePath: string
  taskPrompt: string
  outputFile: string
  mcpConfigFile?: string | null
  contextMcpEndpoint?: string | null
  contextToken?: string | null
  hooksTrusted?: boolean
}): CliDispatchAgentProcess {
  const { program, args } = buildCliAgentInvocation({
    ...input,
    hasContextToken: Boolean(input.contextToken)
  })
  const child = spawnProcess({
    program: input.temporaryCommand?.program ?? program,
    args,
    cwd: input.worktreePath,
    env: input.temporaryCommand?.env ?? buildCliAgentEnv(input.executionPolicy, input.contextToken),
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true
  })
  const chunks: Buffer[] = []
  child.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk))
  if (input.temporaryCommand) {
    child.stderr?.resume()
  } else {
    child.stderr?.on('data', (chunk: Buffer) => chunks.push(chunk))
  }
  child.stdout?.on('error', () => {})
  child.stderr?.on('error', () => {})
  const outputFlushed = new Promise<void>((resolve) => {
    let done = false
    const finish = () => {
      if (done) {
        return
      }
      done = true
      if (!existsSync(input.outputFile) && chunks.length > 0) {
        const text = Buffer.concat(chunks).toString('utf8').slice(-32_000)
        void writeFile(input.outputFile, text, 'utf8')
          .catch(() => {})
          .finally(resolve)
      } else {
        resolve()
      }
    }
    child.on('close', finish)
    child.on('error', finish)
  })
  return Object.assign(child, { outputFlushed })
}
