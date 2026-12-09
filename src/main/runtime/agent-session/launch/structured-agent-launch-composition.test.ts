import { describe, expect, it, vi } from 'vitest'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
import { CLAUDE_STRUCTURED_AGENT } from '../../../claude/structured/claude-structured-agent-definition'
import { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import { type LinkedSkills, NO_LINKED_SKILLS } from '../../../native-chat/native-chat-skill-roots'
import {
  composeStructuredLaunchRead,
  type StructuredAgentLaunchBasis
} from './structured-agent-launch-composition'

const LINKED_SKILLS: LinkedSkills = {
  root: {
    skillsRoot: '/bots/scout/linked/skills',
    pluginDir: '/bots/scout/linked',
    linksOut: true
  },
  projects: [{ name: 'ops', repoPath: '/repos/ops', skills: [] }]
}

async function resolveBasisSnapshot(readOnly: ReadOnlySessionMode | null) {
  const record = agentSessionRecordFixture()
  const identity = {
    sessionId: record.sessionId,
    workspaceId: record.location.workspaceId,
    hostId: record.location.executionHostId,
    agent: 'claude',
    providerHandle: null
  }
  const resolveLinkedSkills = vi.fn(async () => LINKED_SKILLS)
  const resolveOwnSkills = vi.fn(async () => ['/bots/scout/skills/triage'])
  const resolveToolServers = vi.fn(async () => SessionMcpTools.none)
  const prepareVisuals = vi.fn(async () => ({
    folder: '/scratch/visuals',
    skill: {
      skillsRoot: '/orca/visuals/skills',
      pluginDir: '/orca/visuals',
      skillDir: '/orca/visuals/skills/orca-visuals',
      skillFile: '/orca/visuals/skills/orca-visuals/SKILL.md'
    }
  }))

  let captured!: {
    readOnly: StructuredAgentLaunchBasis['readOnly']
    toolFree: boolean
    permissionMode: StructuredAgentLaunchBasis['permissionMode']
    linkedSkills: LinkedSkills
    ownSkills: readonly string[]
    toolServers: SessionMcpTools
    visuals: Awaited<ReturnType<StructuredAgentLaunchBasis['visuals']>>
  }

  const read = composeStructuredLaunchRead(
    CLAUDE_STRUCTURED_AGENT,
    {
      store: {
        selectWritableRecord: () => ({ kind: 'writable', record }),
        requireWritableRecord: () => record,
        pinLaunchDirectory: async () => record
      },
      resolveWorkspacePath: async () => '/repos/worktree',
      resolveBaseEnvironment: async () => ({}),
      resolveAgentEnvironment: async () => ({}),
      readOnlySession: () => readOnly,
      resolveLinkedSkills,
      resolveOwnSkills,
      resolveToolServers,
      prepareVisuals
    },
    async (basis) => {
      captured = {
        readOnly: basis.readOnly,
        toolFree: basis.toolFree,
        permissionMode: basis.permissionMode,
        linkedSkills: await basis.linkedSkills(),
        ownSkills: await basis.ownSkills(),
        toolServers: await basis.toolServers(),
        visuals: await basis.visuals()
      }
      return { launch: {}, env: {}, inheritedEnvToDelete: [] }
    }
  )

  await read(identity)
  return {
    captured,
    resolveLinkedSkills,
    resolveOwnSkills,
    resolveToolServers,
    prepareVisuals
  }
}

describe('composeStructuredLaunch read-only-worker basis isolation', () => {
  it('strips linkedSkills, ownSkills, toolServers, and visuals for read-only-worker while keeping toolFree false', async () => {
    const result = await resolveBasisSnapshot('read-only-worker')

    expect(result.captured).toEqual({
      readOnly: 'read-only-worker',
      toolFree: false,
      permissionMode: 'ask',
      linkedSkills: NO_LINKED_SKILLS,
      ownSkills: [],
      toolServers: SessionMcpTools.none,
      visuals: null
    })
    expect(result.resolveLinkedSkills).not.toHaveBeenCalled()
    expect(result.resolveOwnSkills).not.toHaveBeenCalled()
    expect(result.resolveToolServers).not.toHaveBeenCalled()
    expect(result.prepareVisuals).not.toHaveBeenCalled()
  })

  it('preserves bot look-around linkedSkills and ownSkills', async () => {
    const result = await resolveBasisSnapshot('look-around')

    expect(result.captured.readOnly).toBe('look-around')
    expect(result.captured.linkedSkills).toEqual(LINKED_SKILLS)
    expect(result.captured.ownSkills).toEqual(['/bots/scout/skills/triage'])
    expect(result.captured.toolServers).toBe(SessionMcpTools.none)
    expect(result.captured.visuals).toBeNull()
  })
})
