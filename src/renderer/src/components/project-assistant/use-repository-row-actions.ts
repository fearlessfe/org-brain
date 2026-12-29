import { useEffect, useMemo, useRef, useState } from 'react'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getNewWorkspaceDialogEligibleRepos } from '../../../../shared/new-workspace/new-workspace-dialog-repo'
import { isRepoHidden } from '../../../../shared/project/catalog/hidden-projects'
import type { Repo } from '../../../../shared/repository/repo-types'
import type {
  CloudRepositoryBindingState,
  DesktopExecutionHostStatus,
  LocalSyncBridge,
  ProjectLocalSyncState
} from '../../../../shared/project-assistant-local-sync'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useRepos } from '@/store/repos/use-repository-catalog'
import { matchingClone } from './repository-clone-identity'
import {
  cloneWorkspaceRepository,
  openRepositoryDirectory,
  pickRepositoryDirectory
} from './workspace-repository-directory'

export function useEligibleRepositoryCatalogs() {
  const repos = useRepos()
  const catalog = useMemo(
    () => getNewWorkspaceDialogEligibleRepos(repos).filter((repo) => !isRepoHidden(repo)),
    [repos]
  )
  const localCatalog = useMemo(
    () => catalog.filter((repo) => getRepoExecutionHostId(repo) === 'local'),
    [catalog]
  )
  return { catalog, localCatalog }
}

export function refreshLocalRepoCatalog() {
  const fetchRepos = useAppStore.getState().fetchRepos
  if (typeof fetchRepos === 'function') {
    void fetchRepos({ runtimeEnvironmentId: null }).catch(() => undefined)
  }
}

export async function fetchAdvisoryHostStatus(
  localSync: LocalSyncBridge | null,
  cloudProjectId: string
): Promise<DesktopExecutionHostStatus | null> {
  if (!localSync) {
    return null
  }
  try {
    return await localSync.getHostStatus({ cloudProjectId })
  } catch {
    return null
  }
}

export function indexRepositoryBindings(syncState: ProjectLocalSyncState | null) {
  const byRepoId = new Map<string, CloudRepositoryBindingState>()
  const byCloneKey = new Map<string, CloudRepositoryBindingState>()
  for (const entry of syncState?.repositories ?? []) {
    byRepoId.set(entry.cloudRepositoryId, entry)
    byCloneKey.set(entry.canonicalCloneKey, entry)
  }
  return { byRepoId, byCloneKey }
}

export async function runGuardedAction(
  action: () => Promise<void>,
  onError: (message: string) => void,
  onSettled: () => void,
  isAlive: () => boolean = () => true
): Promise<void> {
  try {
    await action()
  } catch (cause) {
    if (isAlive()) {
      onError(cause instanceof Error ? cause.message : String(cause))
    }
  } finally {
    onSettled()
  }
}

export function useDelayedBusy(busy: boolean, delayMs = 200): boolean {
  const [elapsed, setElapsed] = useState(false)

  useEffect(() => {
    if (!busy || delayMs <= 0) {
      return
    }
    const timer = setTimeout(() => {
      setElapsed(true)
    }, delayMs)
    return () => {
      clearTimeout(timer)
      setElapsed(false)
    }
  }, [busy, delayMs])

  return busy && (delayMs <= 0 || elapsed)
}

export type UseRepositoryRowActionsParams = {
  cloudProjectId: string
  cloudRepositoryId: string | null
  repositoryUrl: string
  binding: CloudRepositoryBindingState | null
  catalog: readonly Repo[]
  localCatalog: readonly Repo[]
  localSync: LocalSyncBridge | null
  onSyncStateUpdated: (state: ProjectLocalSyncState) => void
}

export function useRepositoryRowActions({
  cloudProjectId,
  cloudRepositoryId,
  repositoryUrl,
  binding,
  catalog,
  localCatalog,
  localSync,
  onSyncStateUpdated
}: UseRepositoryRowActionsParams) {
  const t = useTranslate()
  const [ephemeralRepoId, setEphemeralRepoId] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [choosing, setChoosing] = useState(false)
  const showPending = useDelayedBusy(pending)
  const alive = useRef(true)
  const inFlight = useRef(false)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const matches = useMemo(
    () => localCatalog.filter((repo) => matchingClone(repo, repositoryUrl)),
    [localCatalog, repositoryUrl]
  )

  const activeRepoId = binding?.localRepoId ?? ephemeralRepoId
  const boundRepo = activeRepoId ? catalog.find((repo) => repo.id === activeRepoId) : undefined
  const autoRepo = !activeRepoId && matches.length === 1 ? matches[0] : undefined
  const selectedRepo = boundRepo ?? autoRepo
  const ambiguous = !activeRepoId && matches.length > 1
  const isMismatch = binding?.status === 'remote-mismatch'
  const isPendingConfirmation = binding?.status === 'pending-confirmation'
  const hasHooks = Boolean(binding?.hasHooks)
  const hooksTrusted = Boolean(binding?.hooksTrusted)
  const isBoundReadyWithoutCatalog = Boolean(
    binding?.status === 'ready' && binding.localRepoId && !boundRepo
  )
  const isMissing =
    binding?.status === 'missing' || Boolean(activeRepoId && !boundRepo && !binding?.localPath)
  const canReset = Boolean(
    (binding?.localRepoId && localSync && cloudRepositoryId) || ephemeralRepoId
  )

  function perform(action: () => Promise<void>): Promise<void> {
    if (pending || inFlight.current) {
      return Promise.resolve()
    }
    inFlight.current = true
    setPending(true)
    setError('')
    return runGuardedAction(
      action,
      setError,
      () => {
        inFlight.current = false
        if (alive.current) {
          setPending(false)
        }
      },
      () => alive.current
    )
  }

  async function bindRepo(repo: Repo) {
    if (localSync && cloudRepositoryId) {
      const nextState = await localSync.bindRepository({
        cloudProjectId,
        cloudRepositoryId,
        localRepoId: repo.id
      })
      if (!alive.current) {
        return
      }
      onSyncStateUpdated(nextState)
      setEphemeralRepoId(null)
      setChoosing(false)
      return
    }
    if (alive.current) {
      setEphemeralRepoId(repo.id)
      setChoosing(false)
    }
  }

  async function resetBinding() {
    if (localSync && cloudRepositoryId) {
      const nextState = await localSync.unbindRepository({
        cloudProjectId,
        cloudRepositoryId
      })
      if (!alive.current) {
        return
      }
      onSyncStateUpdated(nextState)
    }
    if (alive.current) {
      setEphemeralRepoId(null)
      setChoosing(false)
    }
  }

  async function syncMutation(
    fn: (sync: LocalSyncBridge, repoId: string) => Promise<ProjectLocalSyncState>
  ) {
    if (!localSync || !cloudRepositoryId) {
      return
    }
    const nextState = await fn(localSync, cloudRepositoryId)
    if (alive.current) {
      onSyncStateUpdated(nextState)
    }
  }

  function openOrCloneDirectory() {
    void perform(async () => {
      if (isBoundReadyWithoutCatalog && binding?.localRepoId) {
        await useAppStore.getState().fetchRepos({ runtimeEnvironmentId: null })
        if (!alive.current) {
          return
        }
        const hydrated = useAppStore
          .getState()
          .repos.find((repo) => repo.id === binding.localRepoId)
        if (!hydrated) {
          throw new Error(
            t(
              'projectAssistant.directoryUnavailable',
              'The working directory is unavailable. Reconnect its host or link another folder.'
            )
          )
        }
        await openRepositoryDirectory(hydrated, () => alive.current)
        return
      }
      if (ambiguous) {
        setChoosing(true)
        return
      }
      const repo = selectedRepo ?? (await cloneWorkspaceRepository(repositoryUrl))
      if (!alive.current) {
        return
      }
      if (binding?.localRepoId !== repo.id) {
        await bindRepo(repo)
      }
      await openRepositoryDirectory(repo, () => alive.current)
    })
  }

  function browseDirectory() {
    void perform(async () => {
      const repo = await pickRepositoryDirectory()
      if (repo && alive.current) {
        await bindRepo(repo)
      }
    })
  }

  const primaryLabel = showPending
    ? t('projectAssistant.preparingDirectory', 'Preparing directory…')
    : selectedRepo || isBoundReadyWithoutCatalog
      ? t('projectAssistant.openDirectory', 'Open directory')
      : ambiguous
        ? t('projectAssistant.chooseClone', 'Choose a clone')
        : t('projectAssistant.cloneAndOpen', 'Clone and open')

  return {
    pending,
    showPending,
    error,
    choosing,
    setChoosing,
    boundRepo,
    selectedRepo,
    isMismatch,
    isPendingConfirmation,
    hasHooks,
    hooksTrusted,
    isMissing,
    canReset,
    primaryLabel,
    perform,
    openOrCloneDirectory,
    confirmRepository: () =>
      void perform(() =>
        syncMutation((sync, repoId) =>
          sync.confirmRepository({ cloudProjectId, cloudRepositoryId: repoId })
        )
      ),
    setHooksTrusted: (trusted: boolean) =>
      void perform(() =>
        syncMutation((sync, repoId) =>
          sync.trustRepositoryHooks({ cloudProjectId, cloudRepositoryId: repoId, trusted })
        )
      ),
    selectRepo: (repo: Repo) => void perform(() => bindRepo(repo)),
    browseDirectory,
    resetDirectory: () => void perform(resetBinding)
  }
}
