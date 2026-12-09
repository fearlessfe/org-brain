import path from 'node:path'
import type { DesktopExecutionHostStatus } from '../../shared/project-assistant-local-sync'
import type {
  PairingWorkspaceExecutionHostParams,
  PairingWorkspaceExecutionHostResult
} from '../../shared/remote-runtime/pairing/workspace-execution-host-contract'
import type { PublicSession } from './client-protocol'
import {
  createAgentProbeCache,
  defaultDesktopHostLabel,
  stopActiveHostEntry,
  type ActiveHostEntry,
  type DesktopRunRevokedEvent
} from './desktop-execution-host-protocol'
import { registerDesktopWorkspaceExecutionHostReenabler } from './desktop-execution-host-registry'
import { createDesktopHostScheduler } from './desktop-execution-host-scheduler'
import {
  fetchInitialSession,
  initializeProjectHostEntry,
  readDesktopHostStatus,
  resolveDesktopPairingHostResult,
  SIGNED_OUT_HOST_STATUS
} from './desktop-execution-host-session'
import { createDesktopExecutionHostCredentialStore } from './desktop-execution-host-store'
import type { ProjectAssistantClient } from './workspace-client'
import {
  normalizeApiOrigin,
  type ReadyWorkspaceRepository,
  type WorkspaceProjectScope
} from './workspace-local-project-sync'

export type DesktopExecutionHost = {
  ensureHostForProject(cloudProjectId: string): Promise<{ hostId: string } | null>
  reenableHostForProject(cloudProjectId: string): Promise<DesktopExecutionHostStatus>
  getHostStatus(cloudProjectId: string): Promise<DesktopExecutionHostStatus>
  resolvePairingHost(
    params: PairingWorkspaceExecutionHostParams
  ): Promise<PairingWorkspaceExecutionHostResult>
  notifyRepositoriesChanged(cloudProjectId: string): void
  dispose(): void
}

export function createDesktopExecutionHost(input: {
  client: Pick<ProjectAssistantClient, 'bridge'>
  apiOrigin: string
  serviceKey: string
  userDataPath: string
  getReadyRepositories(scope: WorkspaceProjectScope): Promise<ReadyWorkspaceRepository[]>
  onRunRevoked?: (event: DesktopRunRevokedEvent) => void
}): DesktopExecutionHost {
  const normalizedApiOrigin = normalizeApiOrigin(input.apiOrigin)
  const baseDirectory = path.join(input.userDataPath, 'project-assistant', input.serviceKey)
  const credentialPath = path.join(baseDirectory, 'execution-hosts.json.enc')
  const runsDirectory = path.join(baseDirectory, 'worker-runs')
  const credentials = createDesktopExecutionHostCredentialStore({
    credentialPath,
    apiOrigin: normalizedApiOrigin,
    serviceKey: input.serviceKey
  })
  const getTools = createAgentProbeCache(60_000)
  const hostLabel = defaultDesktopHostLabel()

  let currentSession: PublicSession = { kind: 'signed-out' }
  let sessionInitialized = false
  let sessionGeneration = 0
  let disposed = false
  const activeHosts = new Map<string, ActiveHostEntry>()
  const inflightEnsures = new Map<string, Promise<{ hostId: string } | null>>()
  const pendingStops = new Map<string, Promise<boolean>>()
  const unstoppedEntries = new Map<string, ActiveHostEntry>()

  function stopProjectEntry(projectId: string, entry: ActiveHostEntry): Promise<boolean> {
    // Synchronously start stopActiveHostEntry so in-flight HTTP and child tree termination begin immediately.
    const currentStop = stopActiveHostEntry(entry)
    const prior = pendingStops.get(projectId)
    const tracked = (prior ? prior.then(() => currentStop) : currentStop)
      .then((stopped) => {
        if (!stopped) {
          unstoppedEntries.set(projectId, entry)
        } else if (unstoppedEntries.get(projectId) === entry) {
          unstoppedEntries.delete(projectId)
        }
        return stopped
      })
      .finally(() => {
        if (pendingStops.get(projectId) === tracked) {
          pendingStops.delete(projectId)
        }
      })
    pendingStops.set(projectId, tracked)
    return tracked
  }

  async function awaitProjectStopped(projectId: string): Promise<boolean> {
    const pending = pendingStops.get(projectId)
    if (pending && !(await pending)) {
      return false
    }
    const unstopped = unstoppedEntries.get(projectId)
    if (unstopped) {
      return await stopProjectEntry(projectId, unstopped)
    }
    return true
  }

  function stopAllActiveHosts(): Promise<boolean> {
    sessionGeneration += 1
    const stops: Promise<boolean>[] = []
    for (const [projectId, entry] of activeHosts.entries()) {
      stops.push(stopProjectEntry(projectId, entry))
    }
    activeHosts.clear()
    inflightEnsures.clear()
    credentials.clearVolatile()
    return Promise.all(stops).then((results) => results.every(Boolean))
  }

  function applySession(next: PublicSession): void {
    const previousSubject = currentSession.kind === 'signed-in' ? currentSession.subject : null
    const nextSubject = next.kind === 'signed-in' ? next.subject : null
    sessionInitialized = true
    if (previousSubject !== nextSubject || next.kind === 'signed-out') {
      void stopAllActiveHosts()
    }
    currentSession = next
  }

  async function getSession(): Promise<PublicSession> {
    if (disposed) {
      return { kind: 'signed-out' }
    }
    if (!sessionInitialized) {
      const next = await fetchInitialSession(input.client.bridge)
      if (!sessionInitialized && !disposed) {
        applySession(next)
      }
    }
    return currentSession
  }

  const scheduler = createDesktopHostScheduler({
    credentials,
    normalizedApiOrigin,
    runsDirectory,
    getTools,
    getReadyRepositories: input.getReadyRepositories,
    pollIntervalMs: 30_000,
    activePollIntervalMs: 2_000,
    errorRetryMs: 60_000,
    isCurrent: (generation) => !disposed && generation === sessionGeneration,
    isActiveEntry: (projectId, entry) => activeHosts.get(projectId) === entry,
    onRunRevoked: input.onRunRevoked
  })

  async function ensureHostForProject(cloudProjectId: string): Promise<{ hostId: string } | null> {
    const session = await getSession()
    if (disposed || session.kind !== 'signed-in') {
      return null
    }
    const existing = activeHosts.get(cloudProjectId)
    if (existing?.revoked) {
      return null
    }
    if (existing?.status === 'ready' && existing.hostId && existing.credential) {
      return { hostId: existing.hostId }
    }
    const inflight = inflightEnsures.get(cloudProjectId)
    if (inflight) {
      return inflight
    }
    const generation = sessionGeneration
    const task = initializeProjectHostEntry({
      cloudProjectId,
      subject: session.subject,
      generation,
      isCurrent: () => !disposed && generation === sessionGeneration,
      activeHosts,
      awaitProjectStopped,
      stopEntry: stopProjectEntry,
      credentials,
      bridge: input.client.bridge,
      normalizedApiOrigin,
      hostLabel,
      onReady: (entry, gen) => scheduler.schedule(entry, gen, 0)
    }).finally(() => {
      if (inflightEnsures.get(cloudProjectId) === task) {
        inflightEnsures.delete(cloudProjectId)
      }
    })
    inflightEnsures.set(cloudProjectId, task)
    return task
  }

  async function getHostStatus(cloudProjectId: string): Promise<DesktopExecutionHostStatus> {
    return await readDesktopHostStatus({
      disposed,
      session: await getSession(),
      cloudProjectId,
      normalizedApiOrigin,
      credentials,
      entry: activeHosts.get(cloudProjectId),
      getEntry: () => activeHosts.get(cloudProjectId),
      ensureHostAsync: () => ensureHostForProject(cloudProjectId),
      ensureHostBackground: () => void ensureHostForProject(cloudProjectId),
      getReadyRepositories: input.getReadyRepositories
    })
  }

  async function reenableHostForProject(
    cloudProjectId: string
  ): Promise<DesktopExecutionHostStatus> {
    const session = await getSession()
    if (disposed || session.kind !== 'signed-in') {
      return { ...SIGNED_OUT_HOST_STATUS }
    }
    await inflightEnsures.get(cloudProjectId)?.catch(() => null)
    if (disposed || currentSession.kind !== 'signed-in') {
      return { ...SIGNED_OUT_HOST_STATUS }
    }
    await credentials.clearTombstone(currentSession.subject, cloudProjectId)
    const existing = activeHosts.get(cloudProjectId)
    if (existing) {
      if (!(await stopProjectEntry(cloudProjectId, existing))) {
        existing.status = 'error'
        existing.error = 'Could not stop the previous execution process tree.'
        return await getHostStatus(cloudProjectId)
      }
      if (activeHosts.get(cloudProjectId) === existing) {
        activeHosts.delete(cloudProjectId)
      }
    }
    await ensureHostForProject(cloudProjectId)
    return await getHostStatus(cloudProjectId)
  }

  const unregisterReenabler = registerDesktopWorkspaceExecutionHostReenabler(reenableHostForProject)

  const unsubscribeSession =
    typeof input.client.bridge.onSessionChanged === 'function'
      ? input.client.bridge.onSessionChanged((session) => {
          if (!disposed) {
            applySession(session)
          }
        })
      : undefined

  return {
    ensureHostForProject,
    reenableHostForProject,
    getHostStatus,
    resolvePairingHost: (params) =>
      resolveDesktopPairingHostResult({
        params,
        normalizedApiOrigin,
        getSession,
        isDisposed: () => disposed,
        ensureHostForProject,
        getEntryError: (projectId) => activeHosts.get(projectId)?.error,
        getTools,
        getReadyRepositories: input.getReadyRepositories
      }),
    notifyRepositoriesChanged(cloudProjectId: string): void {
      const entry = activeHosts.get(cloudProjectId)
      if (!entry || entry.status !== 'ready' || !entry.credential || entry.revoked || disposed) {
        return
      }
      if (entry.polling) {
        entry.rescheduleImmediate = true
        return
      }
      scheduler.schedule(entry, sessionGeneration, 0)
    },
    dispose(): void {
      disposed = true
      unregisterReenabler()
      unsubscribeSession?.()
      void stopAllActiveHosts()
    }
  }
}
