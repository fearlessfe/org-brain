import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { z } from 'zod'
import { resolveExecutableCommandAsync } from '../shared/shell/command-resolution/node-cli-command-async-resolution'
import { readExecutionConnection } from './project-execution-agent'
import { supportsProjectPi } from './project-pi-runtime'
import {
  hostConnection,
  jobSchema,
  planJobSchema,
  readJournal,
  readWorkerRegistration,
  receiptSchema,
  type workerConnection,
  writeJournal
} from './project-worker-journal'
import type { ActiveWorkerRun } from './project-worker-run'
import {
  buildCliCapabilitiesPayload,
  classifyWorkerHttpResponse,
  parseJsonSafe,
  type WorkerRequestKind,
  type WorkerResponseClassification
} from './project-worker-revocation'

export const MAX_REVOKED_RUN_TRACKING = 500

export class LegacyHostProtocol extends Error {
  constructor(readonly rejectsHostKind: boolean) {
    super('Unsupported execution host protocol')
  }
}

export class HostRevoked extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly explicitRevocation = false
  ) {
    super(message)
  }
}

export class RunRevoked extends Error {
  constructor(readonly detail: Extract<WorkerResponseClassification, { kind: 'run-revoked' }>) {
    super(detail.message)
  }
}

export function trackBoundedId(set: Set<string>, id: string): void {
  if (set.size >= MAX_REVOKED_RUN_TRACKING) {
    const oldest = set.values().next().value
    if (oldest !== undefined) {
      set.delete(oldest)
    }
  }
  set.add(id)
}

export async function probeHostAgents(cwd: string) {
  const agents = await Promise.all(
    planJobSchema.shape.agent.options.map(async (agent) =>
      (agent === 'pi' ? await supportsProjectPi(cwd) : await resolveExecutableCommandAsync(agent))
        ? agent
        : null
    )
  )
  return { agents: agents.filter((agent) => agent !== null), checkedAt: new Date().toISOString() }
}

export async function resolveWorkerConnection(registrationFile: string, replace: boolean) {
  let connection = replace ? null : await readWorkerRegistration(registrationFile)
  if (!connection) {
    const host = await readExecutionConnection(
      hostConnection,
      'execution-host',
      'Paste the host connection from Orca, then press Enter: '
    )
    await writeJournal(
      registrationFile,
      { ...host, workerId: randomUUID(), hostKind: 'cli' as const, dispatchProtocolV2: true },
      replace,
      { credential: true }
    )
    connection = await readWorkerRegistration(registrationFile)
  }
  if (!connection) {
    throw new Error('Cannot read the execution host registration.')
  }
  return connection
}

export async function postWorkerControl(
  connection: z.infer<typeof workerConnection>,
  body: Record<string, unknown> & { kind: WorkerRequestKind },
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch
) {
  const res = await fetchImpl(connection.endpoint, {
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: `Bearer ${connection.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, workerId: connection.workerId }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)])
  })
  const payload = parseJsonSafe(await res.text())
  const classified = classifyWorkerHttpResponse({
    requestKind: body.kind,
    requestRunId: typeof body.runId === 'string' ? body.runId : undefined,
    status: res.status,
    ok: res.ok,
    payload,
    hasCapabilities: Boolean(body.capabilities)
  })
  if (classified.kind === 'legacy-protocol') {
    throw new LegacyHostProtocol(/\b(hostKind|dispatchProtocolV2)\b/.test(JSON.stringify(payload)))
  }
  if (classified.kind === 'host-revoked') {
    throw new HostRevoked(classified.code, classified.message, classified.explicitRevocation)
  }
  if (classified.kind === 'run-revoked') {
    throw new RunRevoked(classified)
  }
  if (classified.kind === 'retry-error') {
    throw new Error(classified.message)
  }
  return classified
}

export function extractPolledJob(payload: unknown, revokedRuns: ReadonlySet<string>) {
  const rawJob =
    typeof payload === 'object' && payload !== null && 'job' in payload ? payload.job : undefined
  const rawJobId =
    typeof rawJob === 'object' &&
    rawJob !== null &&
    'runId' in rawJob &&
    typeof rawJob.runId === 'string'
      ? rawJob.runId
      : null
  const job =
    rawJob === null || rawJob === undefined || (rawJobId && revokedRuns.has(rawJobId))
      ? null
      : jobSchema.parse(rawJob)
  return { rawJobId, job }
}

export type WorkerCapabilityState = {
  legacy: boolean
  includeParallel: boolean
  includeProtocolCapabilities: boolean
  advertiseRoom: boolean
  nextRoomProbe: number
  agyInstalled: boolean
  includePi: boolean
  rework: boolean
  capabilities?: { agents: z.infer<typeof planJobSchema.shape.agent>[]; checkedAt: string }
}

export function createWorkerCapabilityState(): WorkerCapabilityState {
  return {
    legacy: false,
    includeParallel: true,
    includeProtocolCapabilities: true,
    advertiseRoom: true,
    nextRoomProbe: 0,
    agyInstalled: false,
    includePi: true,
    rework: true
  }
}

export function applyLegacyCapabilityFallback(
  state: WorkerCapabilityState,
  error: LegacyHostProtocol
): void {
  if (state.includeParallel) {
    state.includeParallel = false
    if (!error.rejectsHostKind) {
      return
    }
  }
  if (state.includeProtocolCapabilities) {
    state.includeProtocolCapabilities = false
    state.capabilities = undefined
    return
  }
  if (state.advertiseRoom) {
    state.nextRoomProbe = Date.now() + 60_000
    state.advertiseRoom = false
    state.capabilities = undefined
    return
  }
  if (state.includePi && state.capabilities?.agents.includes('pi')) {
    state.includePi = false
    state.capabilities = undefined
    return
  }
  state.capabilities = undefined
  if (state.rework) {
    state.rework = false
  } else {
    state.legacy = true
  }
}

export async function refreshWorkerCapabilities(
  cwd: string,
  state: WorkerCapabilityState
): Promise<void> {
  if (
    state.legacy ||
    (state.capabilities && Date.now() - Date.parse(state.capabilities.checkedAt) < 60_000)
  ) {
    return
  }
  state.advertiseRoom = Date.now() >= state.nextRoomProbe
  state.capabilities = await probeHostAgents(cwd)
  state.agyInstalled = state.advertiseRoom && Boolean(await resolveExecutableCommandAsync('agy'))
  if (!state.includePi) {
    state.capabilities.agents = state.capabilities.agents.filter((agent) => agent !== 'pi')
  }
}

export function buildWorkerPollBody(
  state: WorkerCapabilityState,
  activeRunIds: readonly string[] = [],
  readyRepositoryIds: readonly string[] = []
) {
  // Listing live runs (even none) lets the service redeliver lost aborts and confirm stops;
  // gated like the protocol capabilities so an old service's strict 400 still falls back.
  const reportActive = state.includeProtocolCapabilities && state.capabilities
  return {
    kind: 'poll' as const,
    ...(reportActive && state.includeParallel && { supportsParallel: true }),
    ...(reportActive && { supportsVerification: true, activeRunIds: activeRunIds.slice(0, 32) }),
    ...(state.advertiseRoom &&
      state.capabilities && {
        roomStageAgents: [
          ...state.capabilities.agents.filter((agent) => agent === 'kimi' || agent === 'codex'),
          ...(state.agyInstalled ? ['agy'] : [])
        ]
      }),
    capabilities:
      state.capabilities &&
      buildCliCapabilitiesPayload({
        base: state.capabilities,
        rework: state.rework,
        includeProtocolCapabilities: state.includeProtocolCapabilities,
        readyRepositoryIds
      })
  }
}

export async function reconcilePolledRunReceipt(input: {
  root: string
  connection: z.infer<typeof workerConnection>
  runId: string
  signal: AbortSignal
  fetchImpl: typeof fetch
  ackedRevokedRuns: Set<string>
}): Promise<void> {
  if (input.ackedRevokedRuns.has(input.runId)) {
    return
  }
  const receipt = await readJournal(
    join(input.root, input.connection.hostId, input.runId, 'result.json'),
    receiptSchema
  ).catch(() => null)
  if (!receipt) {
    return
  }
  trackBoundedId(input.ackedRevokedRuns, input.runId)
  try {
    await postWorkerControl(
      input.connection,
      { ...receipt, runId: input.runId },
      input.signal,
      input.fetchImpl
    )
  } catch (error) {
    if (!(error instanceof RunRevoked)) {
      throw error
    }
  }
}

export async function pruneOrCheckActiveRuns(
  activeRuns: Map<string, ActiveWorkerRun>,
  effectiveRunId: string | undefined
): Promise<void> {
  for (const [id, run] of activeRuns) {
    if (id !== effectiveRunId) {
      await run.stop('Run superseded or retired by project service.')
      if (activeRuns.get(id) === run) {
        activeRuns.delete(id)
      }
    } else if (!(await run.check())) {
      if (activeRuns.get(id) === run) {
        activeRuns.delete(id)
      }
    }
  }
}
