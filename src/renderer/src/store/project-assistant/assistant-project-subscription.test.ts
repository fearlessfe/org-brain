import { describe, expect, it, vi } from 'vitest'
import { createAssistantFixture, ok, project } from './assistant.test-fixture'
import { createProjectAssistantStore } from './project-assistant-store'

describe('project change replay', () => {
  it('refreshes each affected resource once after catching up on historical turns', async () => {
    const { bridge } = createAssistantFixture()
    const store = createProjectAssistantStore(bridge)
    const memory = vi.spyOn(bridge, 'getMemoryStatus')
    const subscribe = bridge.watchProject
    bridge.watchProject = async (input, listener) => {
      for (let sequence = 1; sequence <= 4266; sequence++) {
        listener(ok({ projectId: project.id, sequence, kind: 'turn' }))
      }
      return subscribe(input, listener)
    }
    try {
      await store.start()
      await store.selectProject(project.id)
      // Project selection loads the snapshot once, then reconciles the replay.
      expect(memory).toHaveBeenCalledTimes(2)
    } finally {
      store.dispose()
    }
  })
})
