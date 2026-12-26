import type { Result } from '@orca-cloud/project-assistant-contract'
import type {
  DesktopExecutionHostStatus,
  LocalDispatchResolvedTarget
} from '../../shared/project-assistant-local-sync'
import type {
  PairingWorkspaceDispatchTargetParams,
  PairingWorkspaceDispatchTargetResult,
  PairingWorkspaceExecutionHostParams,
  PairingWorkspaceExecutionHostResult
} from '../../shared/remote-runtime/pairing/workspace-execution-host-contract'
import type { PublicSession } from './client-protocol'
import {
  acquireOrPairHostCredential,
  createActiveHostEntry,
  truncateHostText,
  type ActiveHostEntry,
  type ProbedExecutionTools
} from './desktop-execution-host-protocol'
import { resolveSupervisorScriptPath } from './desktop-execution-host-runner'
import type { DesktopExecutionHostCredentialStore } from './desktop-execution-host-store'
import type { ProjectAssistantClient } from './workspace-client'
import {
  normalizeApiOrigin,
  type ReadyWorkspaceRepository,
  type WorkspaceProjectScope
} from './workspace-local-project-sync'

export const SIGNED_OUT_HOST_STATUS: DesktopExecutionHostStatus = {
  status: 'signed-out',
  hostId: null,
  readyRepositoryIds: [],
  dispatchProtocolV2: false,
  lastHeartbeatAt: null,
  error: null
}

export async function readDesktopHostStatus(input: {
  disposed: boolean
  session: PublicSession
  cloudProjectId: string
  normalizedApiOrigin: string
  credentials: DesktopExecutionHostCredentialStore
  entry: ActiveHostEntry | undefined
  getEntry: () => ActiveHostEntry | undefined
  ensureHostAsync: () => Promise<{ hostId: string } | null>
  ensureHostBackground: () => void
  getReadyRepositories: (scope: WorkspaceProjectScope) => Promise<ReadyWorkspaceRepository[]>
  dispatchProtocolV2?: boolean
}): Promise<DesktopExecutionHostStatus> {
  if (input.disposed || input.session.kind !== 'signed-in') {
    return { ...SIGNED_OUT_HOST_STATUS }
  }
  const v2Enabled = Boolean(input.dispatchProtocolV2)
  const [readyRepos, tombstone] = await Promise.all([
    input.getReadyRepositories({
      apiOrigin: input.normalizedApiOrigin,
      subject: input.session.subject,
      cloudProjectId: input.cloudProjectId
    }),
    input.entry
      ? Promise.resolve(null)
      : input.credentials.readTombstone(input.session.subject, input.cloudProjectId)
  ])
  const readyRepositoryIds = readyRepos.map((repo) => repo.cloudRepositoryId).slice(0, 100)
  let entry = input.entry
  if (!entry && tombstone) {
    await input.ensureHostAsync()
    entry = input.getEntry()
  }
  if (!entry) {
    input.ensureHostBackground()
    return {
      status: 'registering',
      hostId: null,
      readyRepositoryIds,
      dispatchProtocolV2: v2Enabled,
      lastHeartbeatAt: null,
      error: null
    }
  }
  return {
    status: entry.status,
    ...(entry.revoked ? { revoked: true } : {}),
    hostId: entry.hostId,
    readyRepositoryIds,
    dispatchProtocolV2: v2Enabled,
    lastHeartbeatAt: entry.lastHeartbeatAt,
    error: entry.error
  }
}

export async function resolveDesktopPairingHostResult(input: {
  params: PairingWorkspaceExecutionHostParams
  normalizedApiOrigin: string
  getSession: () => Promise<PublicSession>
  isDisposed: () => boolean
  ensureHostForProject: (projectId: string) => Promise<{ hostId: string } | null>
  getEntryError: (projectId: string) => string | null | undefined
  getTools: () => Promise<ProbedExecutionTools>
  getReadyRepositories: (scope: WorkspaceProjectScope) => Promise<ReadyWorkspaceRepository[]>
  dispatchProtocolV2?: boolean
}): Promise<PairingWorkspaceExecutionHostResult> {
  const session = await input.getSession()
  if (input.isDisposed() || session.kind !== 'signed-in') {
    return { status: 'desktop-signed-out' }
  }
  // Never leak desktop subject or origin on mismatch.
  if (
    normalizeApiOrigin(input.params.apiOrigin) !== input.normalizedApiOrigin ||
    session.subject !== input.params.expectedSubject
  ) {
    return { status: 'subject-mismatch' }
  }
  const ensured = await input.ensureHostForProject(input.params.projectId)
  const afterSession = await input.getSession()
  if (input.isDisposed() || afterSession.kind !== 'signed-in') {
    return { status: 'desktop-signed-out' }
  }
  if (afterSession.subject !== input.params.expectedSubject) {
    return { status: 'subject-mismatch' }
  }
  if (!ensured) {
    const reason = input.getEntryError(input.params.projectId) ?? 'Execution host is unavailable'
    return { status: 'unavailable', reason: truncateHostText(reason, 256) }
  }
  const [tools, readyRepos] = await Promise.all([
    input.getTools(),
    input.getReadyRepositories({
      apiOrigin: input.normalizedApiOrigin,
      subject: input.params.expectedSubject,
      cloudProjectId: input.params.projectId
    })
  ])
  const boundedReadyIds = readyRepos.map((repo) => repo.cloudRepositoryId).slice(0, 100)
  return {
    status: 'ready',
    hostId: ensured.hostId,
    capabilities: {
      hostKind: 'desktop',
      dispatchProtocolV2: Boolean(input.dispatchProtocolV2),
      agents: input.dispatchProtocolV2 || boundedReadyIds.length > 0 ? tools.agents : [],
      readyRepositoryIds: boundedReadyIds
    },
    readyRepositoryIds: boundedReadyIds
  }
}

export async function resolveDesktopPairingDispatchTargetResult(input: {
  params: PairingWorkspaceDispatchTargetParams
  normalizedApiOrigin: string
  getSession: () => Promise<PublicSession>
  isDisposed: () => boolean
  resolveTarget: (
    cloudProjectId: string,
    dispatchId: string
  ) => Promise<LocalDispatchResolvedTarget | null>
}): Promise<PairingWorkspaceDispatchTargetResult> {
  const session = await input.getSession()
  if (input.isDisposed() || session.kind !== 'signed-in') {
    return { status: 'desktop-signed-out' }
  }
  if (
    normalizeApiOrigin(input.params.apiOrigin) !== input.normalizedApiOrigin ||
    session.subject !== input.params.expectedSubject
  ) {
    return { status: 'subject-mismatch' }
  }
  const target = await input.resolveTarget(input.params.projectId, input.params.dispatchId)
  return { status: 'ready', target }
}

export async function initializeProjectHostEntry(input: {
  cloudProjectId: string
  subject: string
  generation: number
  isCurrent: () => boolean
  activeHosts: Map<string, ActiveHostEntry>
  awaitProjectStopped: (projectId: string) => Promise<boolean>
  stopEntry: (projectId: string, entry: ActiveHostEntry) => Promise<boolean>
  credentials: DesktopExecutionHostCredentialStore
  bridge: ProjectAssistantClient['bridge']
  normalizedApiOrigin: string
  hostLabel: string
  onReady: (entry: ActiveHostEntry, generation: number) => void
}): Promise<{ hostId: string } | null> {
  const previous = input.activeHosts.get(input.cloudProjectId)
  if (previous) {
    if (!(await input.stopEntry(input.cloudProjectId, previous))) {
      previous.status = 'error'
      previous.error = 'Could not stop the previous execution process tree.'
      return null
    }
  }
  if (!(await input.awaitProjectStopped(input.cloudProjectId))) {
    const failedEntry = createActiveHostEntry(input.cloudProjectId)
    failedEntry.status = 'error'
    failedEntry.error = 'Could not stop the previous execution process tree.'
    if (input.isCurrent()) {
      input.activeHosts.set(input.cloudProjectId, failedEntry)
    }
    return null
  }
  if (!input.isCurrent()) {
    return null
  }
  const entry = createActiveHostEntry(input.cloudProjectId)
  input.activeHosts.set(input.cloudProjectId, entry)
  try {
    const tombstone = await input.credentials.readTombstone(input.subject, input.cloudProjectId)
    if (!input.isCurrent()) {
      return null
    }
    if (tombstone) {
      entry.status = 'error'
      entry.revoked = true
      entry.revocationCode = tombstone.code
      entry.hostId = null
      entry.credential = null
      entry.error = truncateHostText(tombstone.message, 512)
      return null
    }
    const [acquired] = await Promise.all([
      acquireOrPairHostCredential({
        credentials: input.credentials,
        bridge: input.bridge,
        apiOrigin: input.normalizedApiOrigin,
        subject: input.subject,
        projectId: input.cloudProjectId,
        hostLabel: input.hostLabel,
        isCurrent: input.isCurrent
      }),
      resolveSupervisorScriptPath().catch(() => '')
    ])
    if (!input.isCurrent()) {
      return null
    }
    if (!acquired.ok) {
      entry.status = 'error'
      entry.error = acquired.error ?? 'Execution host registration failed'
      return null
    }
    entry.credential = acquired.credential
    entry.hostId = acquired.credential.hostId
    entry.status = 'ready'
    entry.error = null
    input.onReady(entry, input.generation)
    return { hostId: acquired.credential.hostId }
  } catch (error) {
    if (input.isCurrent() && input.activeHosts.get(input.cloudProjectId) === entry) {
      entry.status = 'error'
      entry.hostId = null
      entry.error = truncateHostText(
        error instanceof Error ? error.message : 'Execution host registration failed',
        512
      )
    }
    return null
  }
}

export async function fetchInitialSession(
  bridge: ProjectAssistantClient['bridge']
): Promise<PublicSession> {
  if (typeof bridge.getSession !== 'function') {
    return { kind: 'signed-out' }
  }
  try {
    const result: Result<PublicSession> = await bridge.getSession({})
    return result.kind === 'ok' ? result.value : { kind: 'signed-out' }
  } catch {
    return { kind: 'signed-out' }
  }
}
