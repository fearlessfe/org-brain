import { describe, expect, it } from 'vitest'
import type { HookCallback, HookInput } from '@anthropic-ai/claude-agent-sdk'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import {
  LOOK_AROUND_DISALLOWED_TOOLS,
  type ReadOnlySessionMode,
  REPLY_ONLY_REFUSAL
} from '../../../bots/bot-look-around-policy'
import { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import type { LinkedSkills } from '../../../native-chat/native-chat-skill-roots'
import { createClaudeStructuredLaunchResolver } from '../../../runtime/agent-session/launch/structured-agent-launch-composition.test-support'

const LINKED_SKILLS: LinkedSkills = {
  root: {
    skillsRoot: '/bots/scout/linked/skills',
    pluginDir: '/bots/scout/linked',
    linksOut: true
  },
  projects: [
    {
      name: 'ops',
      repoPath: '/repos/ops',
      skills: [{ name: 'deploy', description: 'Deploy service', skillFile: '/repos/ops/SKILL.md' }]
    }
  ]
}

async function resolveClaudeLaunch(readOnly: ReadOnlySessionMode | null) {
  const record = { ...agentSessionRecordFixture(), providerHandleChain: [] }
  const identity = {
    sessionId: record.sessionId,
    workspaceId: record.location.workspaceId,
    hostId: record.location.executionHostId,
    agent: 'claude',
    providerHandle: null
  }
  const tools = await SessionMcpTools.for(
    { grant: async () => ({ origin: 'http://127.0.0.1:1', token: 'fixture-token' }) },
    { bot: null, agent: 'claude' },
    {
      host: {
        folder: '/host',
        servers: [{ name: 'docs', command: 'docs-mcp', args: [], env: { DOCS_TOKEN: 'secret' } }]
      }
    }
  )
  const resolve = createClaudeStructuredLaunchResolver({
    store: {
      getRecord: (id) => (id === record.sessionId ? record : null),
      pinLaunchDirectory: async () => record
    },
    readOnlySession: () => readOnly,
    resolveLaunchArgs: () => [
      '--add-dir',
      '/escaped/extra-dir',
      '--settings',
      '/escaped/settings.json',
      '--mcp-config',
      '/escaped/mcp.json'
    ],
    resolveCommand: () => ({ command: '/usr/local/bin/claude', prefixArgs: [] }),
    resolveInheritedEnv: async () => ({ PATH: '/usr/bin' }),
    resolveAuthPolicy: () => ({ account: 'system' }),
    hasTranscript: async () => false,
    resolveLinkedSkills: async () => LINKED_SKILLS,
    resolveToolServers: async () => tools,
    prepareVisuals: async () => ({
      folder: '/scratch/visuals',
      skill: {
        skillsRoot: '/orca/visuals/skills',
        pluginDir: '/orca/visuals',
        skillDir: '/orca/visuals/skills/orca-visuals',
        skillFile: '/orca/visuals/skills/orca-visuals/SKILL.md'
      }
    })
  })
  return resolve({ identity, spawnToken: null, permissionMode: 'full-access' })
}

async function runPreToolUse(hook: HookCallback, toolName: string, toolInput: unknown) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: PreToolUse hook reads only hook_event_name, tool_name, and tool_input.
  const input = {
    hook_event_name: 'PreToolUse',
    tool_name: toolName,
    tool_input: toolInput
  } as HookInput
  return hook(input, 'tool-use-1', { signal: new AbortController().signal })
}

describe('Claude read-only worker SDK launch isolation', () => {
  it('strips settingSources, configuredArgs, MCP servers, hooks, skills, and visuals while keeping read tools', async () => {
    const launch = await resolveClaudeLaunch('read-only-worker')

    expect(launch.readOnly).toBe('read-only-worker')
    expect(launch.options.settingSources).toEqual([])
    expect(launch.options.strictMcpConfig).toBe(true)
    expect(launch.options.settings).toEqual({ disableAllHooks: true })
    expect(launch.options.tools).toBeUndefined()
    expect(launch.options.persistSession).toBeUndefined()
    expect(launch.options.permissionMode).toBe('default')
    expect(launch.options.disallowedTools).toEqual([...LOOK_AROUND_DISALLOWED_TOOLS])
    expect(launch.options.additionalDirectories).toEqual([])
    expect(launch.options.plugins).toBeUndefined()
    expect(launch.options.mcpServers).toBeUndefined()
    expect(launch.options.extraArgs).not.toHaveProperty('dangerously-skip-permissions')
    expect(launch.options.extraArgs).not.toHaveProperty('settings')
    expect(launch.options.extraArgs).not.toHaveProperty('mcp-config')
    expect(launch.options.extraArgs).not.toHaveProperty('chrome')

    const hook = launch.options.hooks?.PreToolUse?.[0]?.hooks[0]
    expect(hook).toBeTypeOf('function')

    expect(await runPreToolUse(hook!, 'Read', { file_path: '/repo/README.md' })).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'allow' }
    })
    expect(await runPreToolUse(hook!, 'Bash', { command: 'git status' })).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'allow' }
    })
    const bashWrite = await runPreToolUse(hook!, 'Bash', { command: 'git commit -m leak' })
    expect(bashWrite).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'deny' }
    })
    const bashDenyReason =
      'hookSpecificOutput' in bashWrite &&
      bashWrite.hookSpecificOutput &&
      'permissionDecisionReason' in bashWrite.hookSpecificOutput
        ? bashWrite.hookSpecificOutput.permissionDecisionReason
        : undefined
    expect(bashDenyReason).not.toBe(REPLY_ONLY_REFUSAL)
    expect(await runPreToolUse(hook!, 'Write', { file_path: '/repo/a.ts' })).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'deny' }
    })
    expect(await runPreToolUse(hook!, 'mcp__project__mutate', {})).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'deny' }
    })
  })

  it('preserves bot look-around settingSources and linked skills while reply-only stays tool-free', async () => {
    const lookAround = await resolveClaudeLaunch('look-around')
    expect(lookAround.options.settingSources).toEqual(['user', 'project', 'local'])
    expect(lookAround.options.strictMcpConfig).toBeUndefined()
    expect(lookAround.options.additionalDirectories).toEqual([
      '/escaped/extra-dir',
      '/bots/scout/linked'
    ])

    const replyOnly = await resolveClaudeLaunch('reply-only')
    expect(replyOnly.options.tools).toEqual([])
    expect(replyOnly.options.strictMcpConfig).toBe(true)
    expect(replyOnly.options.settings).toEqual({ disableAllHooks: true })
    expect(replyOnly.options.persistSession).toBe(false)
    const replyHook = replyOnly.options.hooks?.PreToolUse?.[0]?.hooks[0]
    expect(await runPreToolUse(replyHook!, 'Read', { file_path: '/repo/README.md' })).toMatchObject(
      {
        hookSpecificOutput: {
          permissionDecision: 'deny',
          permissionDecisionReason: REPLY_ONLY_REFUSAL
        }
      }
    )
  })
})
