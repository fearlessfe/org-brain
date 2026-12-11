import {
  canonicalCloneKey,
  type ApiError,
  type Project,
  type WorkspaceRepositoryItem,
  type WorkspaceRepositoryItemInput
} from '@orca-cloud/project-assistant-contract'
import type {
  LocalSyncBridge,
  ProjectLocalSyncState
} from '../../../../shared/project-assistant-local-sync'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { normalizeRepositoryUrl } from './ExecutionCheckoutFields'
import { refreshLocalRepoCatalog } from './use-repository-row-actions'
import { toRepositoryItemInput } from './WorkspaceRepositoryControls'

const LEGACY_FALLBACK_CODES = new Set(['invalid-input', 'not-found', 'unsupported-capability'])

export type AppendRepositoriesOutcome =
  | {
      kind: 'ok'
      structured?: { revision: number; items: WorkspaceRepositoryItem[] }
      syncState?: ProjectLocalSyncState
    }
  | { kind: 'error'; error: ApiError }

function safeKey(url: string): string | null {
  try {
    return canonicalCloneKey(normalizeRepositoryUrl(url))
  } catch {
    return null
  }
}

export async function appendWorkspaceRepositories(input: {
  project: Project
  store: ProjectAssistantStore
  additions: readonly WorkspaceRepositoryItemInput[]
  localSync?: LocalSyncBridge | null
}): Promise<AppendRepositoriesOutcome> {
  const {
    project,
    store,
    additions,
    localSync = window.api?.projectAssistantLocalSync ?? null
  } = input
  if (additions.length === 0) {
    return { kind: 'ok' }
  }

  const listed = await store.listProjectRepositories(project.id)
  if (listed.kind === 'ok') {
    const seen = new Set<string>()
    const merged: WorkspaceRepositoryItemInput[] = []

    for (const existing of listed.value.items) {
      seen.add(existing.canonicalCloneKey)
      merged.push(toRepositoryItemInput(existing))
    }
    for (const addition of additions) {
      const key = safeKey(addition.repositoryUrl)
      if (!key || seen.has(key)) {
        continue
      }
      seen.add(key)
      merged.push({
        ...addition,
        repositoryUrl: normalizeRepositoryUrl(addition.repositoryUrl)
      })
    }

    const updated = await store.updateProjectRepositoryItems({
      projectId: project.id,
      expectedRevision: listed.value.revision,
      items: merged
    })
    if (updated.kind === 'error') {
      return updated
    }

    let syncState: ProjectLocalSyncState | undefined
    if (localSync) {
      try {
        syncState = await localSync.syncProject({
          cloudProjectId: project.id,
          cloudProjectName: project.name,
          items: updated.value.items
        })
        refreshLocalRepoCatalog()
      } catch {
        /* Cloud update succeeded; local sync refreshes on next Repositories visit. */
      }
    }

    return {
      kind: 'ok',
      structured: { revision: updated.value.revision, items: updated.value.items },
      syncState
    }
  }

  if (!LEGACY_FALLBACK_CODES.has(listed.error.code)) {
    return { kind: 'error', error: listed.error }
  }

  const existingUrls = project.repositories ?? []
  const seen = new Set<string>()
  const nextUrls: string[] = []
  for (const url of existingUrls) {
    const key = safeKey(url)
    if (key) {
      seen.add(key)
    }
    nextUrls.push(url)
  }
  for (const addition of additions) {
    const normalized = normalizeRepositoryUrl(addition.repositoryUrl)
    const key = safeKey(normalized)
    if (!key || seen.has(key)) {
      continue
    }
    seen.add(key)
    nextUrls.push(normalized)
  }

  const saved = await store.updateProject(project, {
    kind: 'repositories',
    repositories: nextUrls
  })
  if (!saved) {
    return {
      kind: 'error',
      error: store.getState().actionError ?? listed.error
    }
  }
  return { kind: 'ok' }
}
