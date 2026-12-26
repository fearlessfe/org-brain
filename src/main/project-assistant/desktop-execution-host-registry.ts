import type {
  PairedRepositoriesParams,
  PairedRepositoriesResult
} from '../../shared/remote-runtime/pairing/workspace-repositories-contract'
import type { RepositoryRuntime } from './paired-repository-selection'
import type { DesktopExecutionHostStatus } from '../../shared/project-assistant-local-sync'
import type {
  PairingWorkspaceDispatchTargetParams,
  PairingWorkspaceDispatchTargetResult,
  PairingWorkspaceExecutionHostParams,
  PairingWorkspaceExecutionHostResult
} from '../../shared/remote-runtime/pairing/workspace-execution-host-contract'

export type DesktopWorkspaceExecutionHostResolver = (
  params: PairingWorkspaceExecutionHostParams
) => Promise<PairingWorkspaceExecutionHostResult>

export type DesktopWorkspaceDispatchTargetResolver = (
  params: PairingWorkspaceDispatchTargetParams
) => Promise<PairingWorkspaceDispatchTargetResult>

export type DesktopWorkspaceExecutionHostReenabler = (
  cloudProjectId: string
) => Promise<DesktopExecutionHostStatus>

let activeResolver: DesktopWorkspaceExecutionHostResolver | null = null
let activeDispatchTargetResolver: DesktopWorkspaceDispatchTargetResolver | null = null
let activeReenabler: DesktopWorkspaceExecutionHostReenabler | null = null

export function setDesktopWorkspaceExecutionHostResolver(
  resolver: DesktopWorkspaceExecutionHostResolver | null
): void {
  activeResolver = resolver
}

export function setDesktopWorkspaceDispatchTargetResolver(
  resolver: DesktopWorkspaceDispatchTargetResolver | null
): void {
  activeDispatchTargetResolver = resolver
}

export function registerDesktopWorkspaceExecutionHostReenabler(
  reenabler: DesktopWorkspaceExecutionHostReenabler
): () => void {
  activeReenabler = reenabler
  return () => {
    if (activeReenabler === reenabler) {
      activeReenabler = null
    }
  }
}

export async function reenableDesktopWorkspaceExecutionHost(
  cloudProjectId: string
): Promise<DesktopExecutionHostStatus> {
  if (!activeReenabler) {
    return {
      status: 'signed-out',
      hostId: null,
      readyRepositoryIds: [],
      dispatchProtocolV2: false,
      lastHeartbeatAt: null,
      error: null
    }
  }
  return await activeReenabler(cloudProjectId)
}

export async function resolveDesktopWorkspaceExecutionHost(
  params: PairingWorkspaceExecutionHostParams
): Promise<PairingWorkspaceExecutionHostResult> {
  if (!activeResolver) {
    return { status: 'unavailable', reason: 'Project assistant host is not configured' }
  }
  return await activeResolver(params)
}

export async function resolveDesktopWorkspaceDispatchTarget(
  params: PairingWorkspaceDispatchTargetParams
): Promise<PairingWorkspaceDispatchTargetResult> {
  if (!activeDispatchTargetResolver) {
    return { status: 'unavailable', reason: 'Project assistant host is not configured' }
  }
  return await activeDispatchTargetResolver(params)
}

type PairedRepositoriesResolver = (
  params: PairedRepositoriesParams,
  runtime: RepositoryRuntime
) => Promise<PairedRepositoriesResult>
let repositoriesResolver: PairedRepositoriesResolver | null = null

export function setPairedRepositoriesResolver(resolver: PairedRepositoriesResolver | null) {
  repositoriesResolver = resolver
}

export async function resolvePairedRepositories(
  params: PairedRepositoriesParams,
  runtime: RepositoryRuntime
): Promise<PairedRepositoriesResult> {
  if (!repositoriesResolver) {
    return { kind: 'error', code: 'unavailable' }
  }
  const { apiOrigin, projectId, expectedSubject } = params
  const host = await resolveDesktopWorkspaceExecutionHost({
    apiOrigin,
    projectId,
    expectedSubject
  })
  if (host.status !== 'ready') {
    return { kind: 'error', code: host.status === 'unavailable' ? 'unavailable' : 'account' }
  }
  return repositoriesResolver(params, runtime)
}
