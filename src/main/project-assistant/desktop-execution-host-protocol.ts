import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { LegacyExecutionAgents } from '@orca-cloud/project-assistant-contract'
import type { LocalDispatchHostController } from '../../shared/project-assistant-host'
import { resolveExecutableCommandAsync } from '../../shared/shell/command-resolution/node-cli-command-async-resolution'
import {
  classifyDesktopHostResponse,
  parseHostJsonSafe,
  type DesktopControlResponseClassification,
  type DesktopHostControlKind
} from './desktop-execution-host-revocation'
import type { ActiveDesktopWorkerRun } from './desktop-execution-host-runner'
import type {
  DesktopExecutionHostCredentialStore,
  StoredHostCredential
} from './desktop-execution-host-store'
import type { ProjectAssistantClient } from './workspace-client'

const MAX_REVOKED_RUN_HISTORY = 500
const REQUEST_TIMEOUT_MS = 15_000

export type ExecutionAgent = (typeof LegacyExecutionAgents)[number]

export type ProbedExecutionTools = {
  agents: ExecutionAgent[]
  agyInstalled: boolean
}

export type DesktopControlCallResult =
  | { kind: 'ok'; payload: unknown; heartbeatAt: string; revokedRunIds: string[] }
  | { kind: 'run-revoked'; code: string; message: string; runIds: string[] }
  | { kind: 'host-revoked'; code: string; message: string }
  | { kind: 'retry-error'; message: string }
  | { kind: 'aborted' }

export type DesktopRunRevokedEvent = {
  projectId: string
  runIds: string[]
  code: string
  message: string
}

export type ActiveHostEntry = {
  projectId: string
  status: 'registering' | 'ready' | 'error'
  hostId: string | null
  lastHeartbeatAt: string | null
  error: string | null
  revoked: boolean
  revocationCode: string | null
  credential: StoredHostCredential | null
  controller: AbortController
  timer: ReturnType<typeof setTimeout> | null
  includeParallel?: boolean
  protocolTier: 0 | 1 | 2
  activeRun: ActiveDesktopWorkerRun | null
  localDispatchController: LocalDispatchHostController | null
  liveDispatchCount: number
  startupReconciled: boolean
  pendingStoppedRunIds: Set<string>
  unstoppedOrphanRunIds: Set<string>
  revokedRunIds: Set<string>
  ackedRevokedRunIds: Set<string>
  polling: boolean
  rescheduleImmediate: boolean
}

export function truncateHostText(value: string, maxLength: number): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value
}

export function defaultDesktopHostLabel(): string {
  const host = hostname().trim()
  return truncateHostText(host ? `Orca Desktop (${host})` : 'Orca Desktop', 128)
}

export function trackBoundedSet(set: Set<string>, id: string): void {
  if (set.size >= MAX_REVOKED_RUN_HISTORY) {
    const oldest = set.values().next().value
    if (oldest !== undefined) {
      set.delete(oldest)
    }
  }
  set.add(id)
}

export function createAgentProbeCache(
  ttlMs: number,
  isAgentEnabled: (agent: ExecutionAgent) => boolean = () => true
): () => Promise<ProbedExecutionTools> {
  let cached: { tools: ProbedExecutionTools; checkedAtMs: number } | null = null
  return async () => {
    const now = Date.now()
    if (!cached || now - cached.checkedAtMs >= ttlMs) {
      const [detected, agy] = await Promise.all([
        Promise.all(
          LegacyExecutionAgents.map(async (agent) =>
            (await resolveExecutableCommandAsync(agent).catch(() => null)) ? agent : null
          )
        ),
        resolveExecutableCommandAsync('agy').catch(() => null)
      ])
      cached = {
        tools: {
          agents: detected.filter((agent): agent is ExecutionAgent => agent !== null),
          agyInstalled: Boolean(agy)
        },
        checkedAtMs: now
      }
    }
    // Read per call: the agent's switch in settings can change within the TTL.
    return { ...cached.tools, agents: cached.tools.agents.filter(isAgentEnabled) }
  }
}

export function createActiveHostEntry(projectId: string): ActiveHostEntry {
  return {
    projectId,
    status: 'registering',
    hostId: null,
    lastHeartbeatAt: null,
    error: null,
    revoked: false,
    revocationCode: null,
    credential: null,
    controller: new AbortController(),
    timer: null,
    protocolTier: 0,
    activeRun: null,
    localDispatchController: null,
    liveDispatchCount: 0,
    startupReconciled: false,
    pendingStoppedRunIds: new Set(),
    unstoppedOrphanRunIds: new Set(),
    revokedRunIds: new Set(),
    ackedRevokedRunIds: new Set(),
    polling: false,
    rescheduleImmediate: false
  }
}

export async function stopActiveHostEntry(
  entry: ActiveHostEntry,
  message?: string
): Promise<boolean> {
  if (entry.timer !== null) {
    clearTimeout(entry.timer)
    entry.timer = null
  }
  entry.controller.abort()
  const v2Controller = entry.localDispatchController
  let v2Stopped = true
  if (v2Controller) {
    v2Controller.dispose()
    v2Stopped = await v2Controller.stopAll(message ?? 'Execution host stopped').catch(() => false)
    if (entry.localDispatchController === v2Controller) {
      entry.localDispatchController = null
    }
  }
  const active = entry.activeRun
  if (!active) {
    return v2Stopped
  }
  try {
    await active.stop(message)
  } catch {
    return false
  }
  if (entry.activeRun === active) {
    entry.activeRun = null
  }
  return v2Stopped
}

export async function acquireOrPairHostCredential(input: {
  credentials: DesktopExecutionHostCredentialStore
  bridge: ProjectAssistantClient['bridge']
  apiOrigin: string
  subject: string
  projectId: string
  hostLabel: string
  isCurrent: () => boolean
}): Promise<{ ok: true; credential: StoredHostCredential } | { ok: false; error?: string }> {
  const saved = await input.credentials.read(input.subject, input.projectId)
  if (!input.isCurrent()) {
    return { ok: false }
  }
  if (saved) {
    return { ok: true, credential: saved }
  }
  if (typeof input.bridge.pairExecutionHost !== 'function') {
    return { ok: false, error: 'Execution host pairing is unavailable' }
  }
  const paired = await input.bridge.pairExecutionHost({
    projectId: input.projectId,
    label: input.hostLabel
  })
  if (!input.isCurrent()) {
    return { ok: false }
  }
  if (paired.kind === 'error') {
    return { ok: false, error: truncateHostText(paired.error.message, 512) }
  }
  const credential: StoredHostCredential = {
    apiOrigin: input.apiOrigin,
    subject: input.subject,
    projectId: input.projectId,
    hostId: paired.value.hostId,
    token: paired.value.token,
    endpoint: paired.value.endpoint,
    workerId: randomUUID()
  }
  await input.credentials.save(credential)
  return input.isCurrent() ? { ok: true, credential } : { ok: false }
}

export function liveRunIds(entry: ActiveHostEntry): string[] {
  const ids = new Set<string>(entry.unstoppedOrphanRunIds)
  if (entry.activeRun && !entry.activeRun.isTreeStopped()) {
    ids.add(entry.activeRun.id)
  }
  return [...ids]
}

export function buildPollBody(input: {
  workerId: string
  tools: ProbedExecutionTools
  readyRepositoryIds: string[]
  includeParallel?: boolean
  protocolTier: 0 | 1 | 2
  activeRunIds?: readonly string[]
  dispatchProtocolV2?: boolean
}): Record<string, unknown> {
  const checkedAt = new Date().toISOString()
  const hasReadyRepo = input.readyRepositoryIds.length > 0
  const agents = hasReadyRepo ? input.tools.agents : []
  const roomStageAgents = hasReadyRepo
    ? [
        ...agents.filter((agent) => agent === 'kimi' || agent === 'codex'),
        ...(input.tools.agyInstalled ? ['agy'] : [])
      ]
    : undefined
  const capabilities =
    input.protocolTier === 0
      ? {
          agents,
          checkedAt,
          ...(hasReadyRepo ? { rework: true } : {}),
          hostKind: 'desktop' as const,
          dispatchProtocolV2: Boolean(input.dispatchProtocolV2),
          readyRepositoryIds: input.readyRepositoryIds.slice(0, 100)
        }
      : input.protocolTier === 1
        ? { agents, checkedAt, ...(hasReadyRepo ? { rework: true } : {}) }
        : { agents, checkedAt }
  // Listing live runs (even none) lets the service re-send lost revocations and confirm stops.
  return {
    workerId: input.workerId,
    kind: 'poll',
    ...(input.protocolTier === 0 && input.includeParallel && { supportsParallel: true }),
    ...(input.protocolTier < 2 && roomStageAgents ? { roomStageAgents } : {}),
    ...(input.protocolTier === 0
      ? { supportsVerification: true, activeRunIds: (input.activeRunIds ?? []).slice(0, 32) }
      : {}),
    capabilities
  }
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  )
}

export type PostResult = DesktopControlResponseClassification | { kind: 'aborted' }

export async function postHostAction(
  credential: StoredHostCredential,
  body: Record<string, unknown> & { kind: DesktopHostControlKind },
  allowLegacy400: boolean,
  signal: AbortSignal,
  requestFn: typeof fetch = fetch
): Promise<PostResult> {
  try {
    const response = await requestFn(credential.endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${credential.token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ workerId: credential.workerId, ...body }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
    })
    if (signal.aborted) {
      return { kind: 'aborted' }
    }
    const payload = parseHostJsonSafe(await response.text())
    return classifyDesktopHostResponse({
      requestKind: body.kind,
      requestRunId: typeof body.runId === 'string' ? body.runId : undefined,
      status: response.status,
      ok: response.ok,
      payload,
      legacyCapabilitiesOnly: !allowLegacy400
    })
  } catch (error) {
    if (signal.aborted || isAbortError(error)) {
      return { kind: 'aborted' }
    }
    return {
      kind: 'retry-error',
      message: truncateHostText(
        error instanceof Error ? error.message : 'Execution host network error',
        512
      )
    }
  }
}
