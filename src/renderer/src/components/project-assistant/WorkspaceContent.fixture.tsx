import {
  CapabilitiesSchema,
  ConversationSchema,
  MessageSchema,
  OperationSchemas,
  ProjectSchema,
  type WorkspaceRepositoryItem
} from '@orca-cloud/project-assistant-contract'
import { defineFixture } from '../../component-fixtures/component-fixture'
import {
  createAssistantFixture,
  ok,
  project,
  subject
} from '../../store/project-assistant/assistant.test-fixture'
import { ProjectAssistantView } from './ProjectAssistantView'

function buildDemoBridge() {
  const fixture = createAssistantFixture()
  const multiRepoProject = ProjectSchema.parse({
    ...project,
    name: 'orca-platform',
    description: '云端多人协作与多仓库执行工作空间',
    repositories: ['https://github.com/acme/orca-core.git', 'https://github.com/acme/orca-docs.git']
  })
  const room = ConversationSchema.parse({
    id: '30000000-0000-4000-8000-000000000001',
    projectId: multiRepoProject.id,
    title: 'General',
    threadId: 'thread-1',
    resourceId: 'resource-1',
    createdAt: '2026-12-10T00:00:00Z'
  })
  const repoItems: WorkspaceRepositoryItem[] = [
    {
      repositoryId: 'a0000000-0000-4000-8000-000000000001',
      repositoryUrl: 'https://github.com/acme/orca-core.git',
      canonicalCloneKey: 'github.com/acme/orca-core',
      name: 'orca-core',
      description: '核心服务端与协议',
      defaultBranch: 'main',
      roleHint: 'backend'
    },
    {
      repositoryId: 'a0000000-0000-4000-8000-000000000002',
      repositoryUrl: 'https://github.com/acme/orca-docs.git',
      canonicalCloneKey: 'github.com/acme/orca-docs',
      name: 'orca-docs',
      description: '产品与架构文档',
      defaultBranch: 'main',
      roleHint: 'docs'
    }
  ]
  const messages = [
    MessageSchema.parse({
      id: '50000000-0000-4000-8000-000000000001',
      conversationId: room.id,
      turnId: '40000000-0000-4000-8000-000000000001',
      author: { kind: 'user', subject },
      text: '这个项目还需要把前端仓库 https://github.com/acme/orca-web/tree/develop 和移动端 git@github.com:acme/orca-mobile.git（release 分支）加进来。',
      sequence: 1,
      createdAt: '2026-12-10T01:00:00Z'
    })
  ]

  return {
    ...fixture.bridge,
    listProjects: async () => ok({ items: [multiRepoProject], nextCursor: null }),
    listConversations: async () => ok({ items: [room], nextCursor: null }),
    listMessages: async () => ok({ items: messages, nextCursor: null }),
    listProjectRepositories: async () =>
      ok({ projectId: multiRepoProject.id, revision: 1, items: repoItems })
  }
}

export const drawerOpen = defineFixture({
  width: 1180,
  render: () => (
    <div className="h-[680px] w-full border border-border">
      <ProjectAssistantView bridge={buildDemoBridge()} />
    </div>
  ),
  interact: async (frame) => {
    await new Promise((resolve) => setTimeout(resolve, 80))
    const trigger = frame.querySelector<HTMLButtonElement>('[data-workspace-details-trigger]')
    trigger?.click()
    await new Promise((resolve) => setTimeout(resolve, 350))
  }
})

export const candidatesDialogOpen = defineFixture({
  width: 1180,
  render: () => (
    <div className="h-[680px] w-full border border-border">
      <ProjectAssistantView bridge={buildDemoBridge()} />
    </div>
  ),
  interact: async (frame) => {
    await new Promise((resolve) => setTimeout(resolve, 100))
    const buttons = [...frame.querySelectorAll('button')]
    const addBtn = buttons.find(
      (btn) => btn.textContent?.includes('Select & add') || btn.textContent?.includes('选择并添加')
    )
    addBtn?.click()
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
})

function buildAgentBridge() {
  return {
    ...buildDemoBridge(),
    getCapabilities: async () =>
      ok(
        CapabilitiesSchema.parse({
          contractVersion: 1,
          capabilitiesVersion: 1,
          model: {
            kind: 'supported',
            revision: 'pi-room-chat-v1:glm-5.4:images-v1:local-dispatch-v1:room-cli-v2'
          },
          memory: { kind: 'supported', revision: 'tencent-agent-memory-v1' },
          semanticRecall: { kind: 'unsupported', reason: 'Recall is managed by the Proxy' },
          multiUser: { kind: 'supported', revision: 'project-room-contributions-v1' }
        })
      ),
    listExecutionHosts: async () =>
      ok(
        OperationSchemas.listExecutionHosts.output.parse({
          hosts: [
            {
              id: 'a0000000-0000-4000-8000-000000000010',
              label: 'Orca Desktop (fixture-mini)',
              lastSeen: '2026-12-13T00:00:00Z',
              capabilities: {
                agents: ['codex', 'claude', 'kimi'],
                checkedAt: '2026-12-13T00:00:00Z',
                hostKind: 'desktop',
                dispatchProtocolV2: true,
                readyRepositoryIds: ['a0000000-0000-4000-8000-000000000001']
              }
            }
          ]
        })
      )
  }
}

export const agentMention = defineFixture({
  width: 1180,
  render: () => (
    <div className="h-[680px] w-full border border-border">
      <ProjectAssistantView bridge={buildAgentBridge()} />
    </div>
  ),
  interact: async (frame) => {
    await new Promise((resolve) => setTimeout(resolve, 400))
    const textarea = frame.querySelector<HTMLTextAreaElement>('textarea[role=combobox]')
    if (!textarea) {
      throw new Error('composer textarea not rendered')
    }
    textarea.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      textarea,
      '@'
    )
    textarea.setSelectionRange(1, 1)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
})
