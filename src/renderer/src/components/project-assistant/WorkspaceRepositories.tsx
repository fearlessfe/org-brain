import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  ApiError,
  Project,
  WorkspaceRepositoryItem,
  WorkspaceRepositoryItemInput
} from '@orca-cloud/project-assistant-contract'
import type {
  DesktopExecutionHostStatus,
  LocalSyncBridge,
  ProjectLocalSyncState
} from '../../../../shared/project-assistant-local-sync'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantError } from './AssistantFeedback'
import { LegacyRepositoriesSection } from './LegacyRepositoryRow'
import { LinkLocalProjectDialog } from './LinkLocalProjectDialog'
import {
  fetchAdvisoryHostStatus,
  indexRepositoryBindings,
  refreshLocalRepoCatalog,
  useDelayedBusy,
  useEligibleRepositoryCatalogs
} from './use-repository-row-actions'
import { DesktopHostStatusBadge, LocalProjectLinkSummary } from './WorkspaceRepositoriesHeader'
import { StructuredRepositoriesSection } from './WorkspaceRepositoryRow'

type LoadState =
  | { kind: 'loading' }
  | { kind: 'structured'; revision: number; items: WorkspaceRepositoryItem[] }
  | { kind: 'legacy' }
  | { kind: 'unavailable' }
  | { kind: 'error'; error: ApiError }

type LoadedScope = { projectId: string; subject: string; revision: number; name: string }

const LEGACY_FALLBACK_CODES = new Set(['invalid-input', 'not-found', 'unsupported-capability'])

async function runReenableDesktopHost(input: {
  localSync: LocalSyncBridge
  cloudProjectId: string
  isCurrent: () => boolean
  onSuccess: (status: DesktopExecutionHostStatus) => void
  onError: (message: string) => void
  onSettled: () => void
}): Promise<void> {
  try {
    const status = await input.localSync.reenableHost({ cloudProjectId: input.cloudProjectId })
    if (input.isCurrent()) {
      input.onSuccess(status)
    }
  } catch (cause) {
    if (input.isCurrent()) {
      input.onError(cause instanceof Error ? cause.message : String(cause))
    }
  } finally {
    if (input.isCurrent()) {
      input.onSettled()
    }
  }
}

export default function WorkspaceRepositories(props: {
  project: Project
  subject: string
  editable: boolean
  busy: boolean
  store: ProjectAssistantStore
}) {
  const { project, subject, editable, busy, store } = props
  const t = useTranslate()
  const { catalog, localCatalog } = useEligibleRepositoryCatalogs()
  const localSync: LocalSyncBridge | null = window.api?.projectAssistantLocalSync ?? null

  const [loadState, setLoadState] = useState<LoadState>({ kind: 'loading' })
  const [syncState, setSyncState] = useState<ProjectLocalSyncState | null>(null)
  const [hostStatus, setHostStatus] = useState<DesktopExecutionHostStatus | null>(null)
  const [reenablingHost, setReenablingHost] = useState(false)
  const [localSyncError, setLocalSyncError] = useState('')
  const [mutationError, setMutationError] = useState<ApiError | null>(null)
  const [linkDialogOpen, setLinkDialogOpen] = useState(false)
  const showLoading = useDelayedBusy(loadState.kind === 'loading')

  const generation = useRef(0)
  const loadedScope = useRef<LoadedScope | null>(null)
  const recordScope = useCallback(
    (revision: number) => {
      loadedScope.current = { projectId: project.id, subject, revision, name: project.name }
    },
    [project.id, project.name, subject]
  )

  const refreshHostStatus = useCallback(
    async (cloudProjectId: string, ticket?: number) => {
      const status = await fetchAdvisoryHostStatus(localSync, cloudProjectId)
      if (status && (ticket === undefined || generation.current === ticket)) {
        setHostStatus(status)
      }
    },
    [localSync]
  )

  const handleReenableHost = useCallback(() => {
    if (!localSync || reenablingHost) {
      return
    }
    const ticket = generation.current
    setReenablingHost(true)
    void runReenableDesktopHost({
      localSync,
      cloudProjectId: project.id,
      isCurrent: () => generation.current === ticket,
      onSuccess: (status) => {
        setHostStatus(status)
        setLocalSyncError('')
        void store.loadExecutionHosts()
      },
      onError: setLocalSyncError,
      onSettled: () => setReenablingHost(false)
    })
  }, [localSync, project.id, reenablingHost, store])

  const applySyncState = useCallback(
    (nextState: ProjectLocalSyncState, ticket?: number) => {
      if (ticket !== undefined && generation.current !== ticket) {
        return
      }
      setSyncState(nextState)
      setLocalSyncError('')
      refreshLocalRepoCatalog()
      void refreshHostStatus(project.id, ticket)
    },
    [project.id, refreshHostStatus]
  )

  const syncStructuredLocalState = useCallback(
    async (items: WorkspaceRepositoryItem[], ticket?: number) => {
      if (!localSync) {
        return
      }
      try {
        applySyncState(
          await localSync.syncProject({
            cloudProjectId: project.id,
            cloudProjectName: project.name,
            items
          }),
          ticket
        )
      } catch (cause) {
        if (ticket === undefined || generation.current === ticket) {
          setLocalSyncError(cause instanceof Error ? cause.message : String(cause))
        }
      }
    },
    [localSync, project.id, project.name, applySyncState]
  )

  const loadRepositories = useCallback(async () => {
    const ticket = ++generation.current
    setMutationError(null)
    setLocalSyncError('')
    const result = await store.listProjectRepositories(project.id)
    if (generation.current !== ticket) {
      return
    }
    if (result.kind === 'ok') {
      recordScope(result.value.revision)
      setLoadState({ kind: 'structured', ...result.value })
      await syncStructuredLocalState(result.value.items, ticket)
      return
    }
    if (!LEGACY_FALLBACK_CODES.has(result.error.code)) {
      setLoadState({ kind: 'error', error: result.error })
      return
    }
    recordScope(project.revision)
    if (!project.repositories) {
      setLoadState({ kind: 'unavailable' })
      return
    }
    setLoadState({ kind: 'legacy' })
    if (!localSync) {
      return
    }
    try {
      const state = await localSync.getState({ cloudProjectId: project.id })
      if (generation.current === ticket) {
        setSyncState(state)
      }
    } catch (cause) {
      if (generation.current === ticket) {
        setLocalSyncError(cause instanceof Error ? cause.message : String(cause))
      }
    }
    await refreshHostStatus(project.id, ticket)
  }, [
    project.id,
    project.revision,
    project.repositories,
    store,
    localSync,
    recordScope,
    syncStructuredLocalState,
    refreshHostStatus
  ])

  useEffect(() => {
    const prev = loadedScope.current
    const scopeChanged = !prev || prev.projectId !== project.id || prev.subject !== subject
    if (!scopeChanged && prev.revision === project.revision && prev.name === project.name) {
      return
    }
    if (scopeChanged) {
      setLoadState({ kind: 'loading' })
      setSyncState(null)
      setHostStatus(null)
    }
    void loadRepositories()
  }, [project.id, project.revision, project.name, subject, loadRepositories])

  const saveStructuredItems = useCallback(
    async (nextItems: WorkspaceRepositoryItemInput[]): Promise<boolean> => {
      if (loadState.kind !== 'structured') {
        return false
      }
      setMutationError(null)
      const result = await store.updateProjectRepositoryItems({
        projectId: project.id,
        expectedRevision: loadState.revision,
        items: nextItems
      })
      if (result.kind === 'error') {
        setMutationError(result.error)
        return false
      }
      recordScope(result.value.revision)
      setLoadState({ kind: 'structured', ...result.value })
      await syncStructuredLocalState(result.value.items)
      return true
    },
    [loadState, project.id, store, recordScope, syncStructuredLocalState]
  )

  if (loadState.kind === 'unavailable') {
    return (
      <p className="text-sm text-muted-foreground">
        {t(
          'projectAssistant.repositoriesUnavailable',
          'Update the workspace service to use shared repositories.'
        )}
      </p>
    )
  }
  if (loadState.kind === 'loading') {
    return (
      <section className="mx-auto w-full max-w-3xl py-3" aria-busy="true">
        {showLoading && (
          <div role="status" className="flex items-center gap-2 py-3 text-sm text-muted-foreground">
            <LoadingSpinner className="size-4" />
            {t('projectAssistant.loading', 'Loading…')}
          </div>
        )}
      </section>
    )
  }
  if (loadState.kind === 'error') {
    return (
      <section className="mx-auto w-full max-w-3xl py-3">
        <AssistantError error={loadState.error} retry={() => void loadRepositories()} />
      </section>
    )
  }

  const bindings = indexRepositoryBindings(syncState)
  const sharedSectionProps = {
    catalog,
    localCatalog,
    localSync,
    editable,
    busy,
    onSyncStateUpdated: applySyncState
  }

  return (
    <section className="mx-auto w-full max-w-3xl space-y-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">
          {t('projectAssistant.sharedRepositories', 'Workspace repositories')}
        </h2>
        {hostStatus && (
          <DesktopHostStatusBadge
            hostStatus={hostStatus}
            reenabling={reenablingHost}
            onReenable={localSync ? handleReenableHost : undefined}
          />
        )}
      </div>
      {hostStatus?.status === 'error' && hostStatus.error && (
        <p role="alert" className="text-xs text-destructive">
          {hostStatus.error}
        </p>
      )}
      {localSync && syncState && (
        <LocalProjectLinkSummary
          syncState={syncState}
          onOpenLinkDialog={() => setLinkDialogOpen(true)}
        />
      )}
      {localSyncError && (
        <p role="alert" className="break-words text-xs text-destructive">
          {localSyncError}
        </p>
      )}
      {mutationError && (
        <AssistantError error={mutationError} retry={() => void loadRepositories()} />
      )}
      {loadState.kind === 'structured' ? (
        <StructuredRepositoriesSection
          {...sharedSectionProps}
          cloudProjectId={project.id}
          items={loadState.items}
          bindingByRepoId={bindings.byRepoId}
          onSaveItems={saveStructuredItems}
        />
      ) : (
        <LegacyRepositoriesSection
          {...sharedSectionProps}
          project={project}
          bindingByCloneKey={bindings.byCloneKey}
          store={store}
        />
      )}
      {localSync && (
        <LinkLocalProjectDialog
          open={linkDialogOpen}
          cloudProjectId={project.id}
          cloudProjectName={project.name}
          currentLocalProjectId={syncState?.localProjectId ?? null}
          localSync={localSync}
          onLinked={applySyncState}
          onOpenChange={setLinkDialogOpen}
        />
      )}
    </section>
  )
}
