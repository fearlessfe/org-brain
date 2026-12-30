import {
  OperationSchemas,
  type ProjectAssistantBridge
} from '@orca-cloud/project-assistant-contract'
import { defineFixture } from '../../component-fixtures/component-fixture'
import {
  conversation,
  createAssistantFixture,
  ok,
  otherProject,
  planVersion,
  project
} from '../../store/project-assistant/assistant.test-fixture'
import { ProjectAssistantView } from './ProjectAssistantView'

function sampleWorkspace(): ProjectAssistantBridge {
  const tasks = OperationSchemas.listMyWork.output.parse({
    serverTime: '2026-12-13T09:00:00Z',
    badgeCount: 2,
    hasRisk: true,
    total: 2,
    counts: { action: 2, attention: 1, following: 1, later: 1 },
    nextCursor: null,
    items: [project, otherProject].map(({ id, name }, index) => ({
      itemKey: (index ? 'a' : 'b').repeat(64),
      kind: index ? 'rework' : 'inspect-submission',
      group: 'action',
      stateRevision: 0,
      risk: index ? 'returned-twice' : 'long-wait',
      repeatedChecks: index ? [1, 3] : undefined,
      project: { id, name },
      title: index ? '移动端工作空间切换与离线恢复' : '桌面端发布前的权限回归检查',
      currentVersion: index ? 2 : 1,
      enteredAt: '2026-12-12T08:00:00Z',
      target: {
        planId: planVersion.planId,
        version: 1,
        submission: index + 1,
        conversationId: conversation.id
      }
    }))
  })
  const memory = OperationSchemas.searchVisibleMemory.output.parse({
    items: [project, otherProject].map(({ id, name }, index) => ({
      projectId: id,
      projectName: name,
      version: 1,
      entry: {
        id: `a0000000-0000-4000-8000-00000000000${index + 1}`,
        category: index ? 'constraint' : 'decision',
        text: index
          ? '离线时保留未发送的草稿，恢复连接后由用户确认发送。'
          : '发布前先验证项目成员和房间权限，再开放灰度。',
        source: index
          ? { kind: 'manual' }
          : { kind: 'plan', planId: planVersion.planId, version: 1, section: '发布条件' }
      }
    })),
    nextCursor: null
  })
  return {
    ...createAssistantFixture().bridge,
    getWorkCapabilities: async () =>
      ok({ personalWork: true, visibleMemory: true, workActivity: true }),
    listMyWork: async () => ok(tasks),
    searchVisibleMemory: async () => ok(memory)
  }
}

function workspacePage(index: number) {
  return defineFixture({
    width: 1180,
    render: () => (
      <div className="h-[680px] w-full border border-border">
        <ProjectAssistantView bridge={sampleWorkspace()} />
      </div>
    ),
    interact: async (frame) => {
      await new Promise((resolve) => setTimeout(resolve, 300))
      const button = frame.querySelectorAll<HTMLButtonElement>('nav button')[index]
      if (!button) {
        throw new Error('Workspace navigation is unavailable')
      }
      button.click()
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  })
}

export const work = workspacePage(0)
export const memory = workspacePage(1)
