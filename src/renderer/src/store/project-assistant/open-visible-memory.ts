import type { ContextSource, VisibleMemoryItem } from '@orca-cloud/project-assistant-contract'
import type { ProjectAssistantStore } from './project-assistant-store'

function sameSource(current: ContextSource, expected: ContextSource) {
  switch (current.kind) {
    case 'manual':
      return expected.kind === 'manual'
    case 'message':
      return expected.kind === 'message' && current.messageId === expected.messageId
    case 'plan':
      return (
        expected.kind === 'plan' &&
        current.planId === expected.planId &&
        current.version === expected.version &&
        current.section === expected.section
      )
  }
}

export async function openVisibleMemory(
  store: ProjectAssistantStore,
  item: VisibleMemoryItem,
  showSource = false
): Promise<'stale' | void> {
  const current = store.captureWorkspacePage()
  const before = store.getState()
  if (before.workspacePage !== 'memory') {
    return
  }
  const sameProject =
    before.projectId === item.projectId && before.selectedProject?.id === item.projectId
  await (sameProject ? store.loadContext() : store.selectProject(item.projectId))
  const { workspacePage, projectId, selectedProject, context } = store.getState()
  if (!current() || workspacePage !== 'memory' || projectId !== item.projectId) {
    return
  }
  if (
    selectedProject?.id !== item.projectId ||
    selectedProject.status !== 'active' ||
    context.kind !== 'ready' ||
    context.value.projectId !== item.projectId ||
    context.value.version !== item.version
  ) {
    return 'stale'
  }
  const entry = context.value.entries.find((candidate) => candidate.id === item.entry.id)
  if (
    !entry ||
    entry.text !== item.entry.text ||
    entry.category !== item.entry.category ||
    !sameSource(entry.source, item.entry.source)
  ) {
    return 'stale'
  }
  store.closeSource()
  store.showWorkspacePage('project')
  store.setActiveTab('context')
  if (showSource && entry.source.kind !== 'manual') {
    await store.showSource(entry.source)
  }
}
