export type ExecutionHostControlKind =
  | 'poll'
  | 'heartbeat'
  | 'observe'
  | 'complete'
  | 'fail'
  | 'room-result'

export type ExecutionHostResponseClassification =
  | { kind: 'ok'; payload: unknown; revokedRunIds: string[]; ackRequiredRunIds: string[] }
  | { kind: 'legacy-protocol' }
  | {
      kind: 'run-revoked'
      code: string
      message: string
      runIds: string[]
      verifyHost: boolean
      requiresAck: boolean
    }
  | { kind: 'host-revoked'; code: string; message: string; explicitRevocation: boolean }
  | { kind: 'retry-error'; message: string }

const EXPLICIT_HOST_CODES = new Set(['host-revoked', 'forbidden', 'project-archived'])
const HOST_REVOKED_CODES = new Set([...EXPLICIT_HOST_CODES, 'unauthenticated'])
const RUN_REVOKED_CODES = new Set(['run-revoked', 'room-access-revoked', 'cancelled'])
const EXPLICIT_HOST_STATUSES = new Set([
  'revoked',
  'forbidden',
  'archived',
  'host-revoked',
  'project-archived'
])
const HOST_STATUS_REVOKED = new Set([...EXPLICIT_HOST_STATUSES, 'deleted'])
const RUN_STATUS_REVOKED = new Set(['revoked', 'revoking', ...RUN_REVOKED_CODES])
const TRANSIENT_409_CODES = new Set([
  'version-conflict',
  'active-turn',
  'idempotency-conflict',
  'attempt-conflict'
])

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function collectStrings(value: unknown, target: Set<string>): void {
  if (!Array.isArray(value)) {
    return
  }
  for (const item of value) {
    if (typeof item === 'string' && item.length > 0) {
      target.add(item)
    }
  }
}

export function parseExecutionHostJsonSafe(text: string): unknown {
  if (!text.trim()) {
    return null
  }
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** Per-run revocation codes from a poll reply's `revokedRuns: [{ runId, code }]`. */
export function revokedRunCodes(payload: unknown): Map<string, string> {
  const codes = new Map<string, string>()
  const items = asRecord(payload)?.revokedRuns
  for (const item of Array.isArray(items) ? items : []) {
    const record = asRecord(item)
    const runId = asString(record?.runId)
    const code = asString(record?.code)
    if (runId && code) {
      codes.set(runId, code)
    }
  }
  return codes
}

export function revocationStopEvidence(code: string): string {
  return `Stopped locally after revocation: ${code}`.slice(0, 4000)
}

function extractRevokedRuns(
  root: Record<string, unknown> | null,
  requestRunId: string | undefined,
  isHostLevel: boolean
) {
  const revoked = new Set<string>()
  const ackRequired = new Set<string>()
  const jobObj = asRecord(root?.job)
  const runObj = asRecord(root?.run)
  const runStatus =
    asString(root?.runStatus) ??
    asString(runObj?.status) ??
    asString(runObj?.phase) ??
    asString(jobObj?.status) ??
    asString(jobObj?.phase)
  const topStatus = asString(root?.status)

  for (const key of ['abortRunIds', 'revokedRunIds', 'abortDispatchIds', 'revokedDispatchIds']) {
    collectStrings(root?.[key], revoked)
  }
  for (const runId of revokedRunCodes(root).keys()) {
    revoked.add(runId)
  }
  const directRunId = asString(root?.revokedRunId)
  if (directRunId) {
    revoked.add(directRunId)
  }
  for (const obj of [jobObj, runObj]) {
    const id = asString(obj?.runId)
    const status = asString(obj?.status)
    const phase = asString(obj?.phase)
    if (
      id &&
      (obj?.revoked === true ||
        RUN_STATUS_REVOKED.has(status ?? '') ||
        RUN_STATUS_REVOKED.has(phase ?? ''))
    ) {
      revoked.add(id)
    }
    if (id && (status === 'revoking' || phase === 'revoking')) {
      ackRequired.add(id)
    }
  }
  const payloadRunId = asString(root?.runId)
  if (
    payloadRunId &&
    (root?.runRevoked === true ||
      RUN_STATUS_REVOKED.has(runStatus ?? '') ||
      (isHostLevel && (topStatus === 'revoked' || root?.revoked === true)))
  ) {
    revoked.add(payloadRunId)
  }
  const requiresAck =
    root?.requiresAck === true ||
    jobObj?.requiresAck === true ||
    runObj?.requiresAck === true ||
    runStatus === 'revoking' ||
    ackRequired.size > 0
  if (requiresAck) {
    for (const id of revoked) {
      ackRequired.add(id)
    }
    if (requestRunId) {
      ackRequired.add(requestRunId)
    }
  }
  return {
    jobObj,
    runObj,
    runStatus,
    topStatus,
    payloadRunId,
    requiresAck,
    revokedRunIds: [...revoked],
    ackRequiredRunIds: [...ackRequired]
  }
}

export function classifyExecutionHostHttpResponse(input: {
  requestKind: ExecutionHostControlKind
  requestRunId?: string
  status: number
  ok: boolean
  payload: unknown
  allowLegacyFallback: boolean
  treatInvalidInputAsHostRevoked?: boolean
  defaultHostRevokedMessage?: string
  defaultRunRevokedMessage?: string
  retryErrorPrefix?: string
  retryErrorSuffix?: string
}): ExecutionHostResponseClassification {
  const root = asRecord(input.payload)
  const errorObj = asRecord(root?.error)
  const hostObj = asRecord(root?.host)
  const errorCode = asString(errorObj?.code) ?? asString(root?.code)
  const reasonCode = asString(root?.reason)
  const errorMessage = asString(errorObj?.message) ?? asString(root?.message) ?? reasonCode
  const hostStatus = asString(root?.hostStatus) ?? asString(hostObj?.status)
  const isHostLevel =
    input.requestKind === 'poll' || (input.requestKind === 'heartbeat' && !input.requestRunId)
  const extracted = extractRevokedRuns(root, input.requestRunId, isHostLevel)
  const { jobObj, runObj, runStatus, topStatus, payloadRunId, revokedRunIds } = extracted
  const isRunCode = errorCode !== null && RUN_REVOKED_CODES.has(errorCode)
  const hostFlagWithoutRun =
    isHostLevel && revokedRunIds.length === 0 && !jobObj && !runObj && payloadRunId === null

  const hostRevoked =
    (errorCode !== null && HOST_REVOKED_CODES.has(errorCode)) ||
    root?.hostRevoked === true ||
    hostObj?.revoked === true ||
    (hostStatus !== null && HOST_STATUS_REVOKED.has(hostStatus)) ||
    (HOST_STATUS_REVOKED.has(topStatus ?? '') && topStatus !== 'revoked') ||
    (HOST_STATUS_REVOKED.has(reasonCode ?? '') && reasonCode !== 'revoked') ||
    (hostFlagWithoutRun && (topStatus === 'revoked' || root?.revoked === true)) ||
    (isHostLevel &&
      [401, 403, 404, 410].includes(input.status) &&
      !isRunCode &&
      revokedRunIds.length === 0) ||
    (!isHostLevel && [401, 403].includes(input.status) && !isRunCode) ||
    (isHostLevel && input.status === 409 && !isRunCode && !TRANSIENT_409_CODES.has(errorCode ?? ''))

  if (hostRevoked) {
    const resolvedStatus = hostStatus === 'revoked' ? 'host-revoked' : hostStatus
    const resolvedTop = topStatus === 'revoked' ? 'host-revoked' : topStatus
    const explicitRevocation =
      (errorCode !== null && EXPLICIT_HOST_CODES.has(errorCode)) ||
      (input.status === 403 && !isRunCode) ||
      root?.hostRevoked === true ||
      hostObj?.revoked === true ||
      (hostStatus !== null && EXPLICIT_HOST_STATUSES.has(hostStatus)) ||
      (topStatus !== null &&
        EXPLICIT_HOST_STATUSES.has(topStatus) &&
        (topStatus !== 'revoked' || isHostLevel)) ||
      (reasonCode !== null && EXPLICIT_HOST_STATUSES.has(reasonCode) && reasonCode !== 'revoked') ||
      (hostFlagWithoutRun && root?.revoked === true)
    return {
      kind: 'host-revoked',
      code: errorCode ?? resolvedStatus ?? resolvedTop ?? `http-${input.status}`,
      message:
        errorMessage ??
        input.defaultHostRevokedMessage ??
        'Execution host authorization unavailable',
      explicitRevocation
    }
  }

  const perRunRevoked =
    isRunCode ||
    (!input.ok && !isHostLevel && [404, 409, 410].includes(input.status)) ||
    (!isHostLevel &&
      (RUN_STATUS_REVOKED.has(topStatus ?? '') ||
        RUN_STATUS_REVOKED.has(runStatus ?? '') ||
        root?.revoked === true ||
        runObj?.revoked === true ||
        root?.abort === true ||
        root?.runRevoked === true ||
        (root?.ack === false && RUN_STATUS_REVOKED.has(reasonCode ?? ''))))

  if (perRunRevoked) {
    return {
      kind: 'run-revoked',
      code: errorCode ?? runStatus ?? topStatus ?? `http-${input.status}`,
      message: errorMessage ?? input.defaultRunRevokedMessage ?? 'Run revoked before completion.',
      runIds:
        revokedRunIds.length > 0 ? revokedRunIds : input.requestRunId ? [input.requestRunId] : [],
      verifyHost:
        !input.ok &&
        !isHostLevel &&
        [404, 410].includes(input.status) &&
        (errorCode === null || errorCode === 'not-found'),
      requiresAck: extracted.requiresAck
    }
  }

  if (input.status === 400) {
    if (input.allowLegacyFallback && (errorCode === null || errorCode === 'invalid-input')) {
      return { kind: 'legacy-protocol' }
    }
    if (input.treatInvalidInputAsHostRevoked) {
      return {
        kind: 'host-revoked',
        code: errorCode ?? 'invalid-input',
        message:
          errorMessage ??
          input.defaultHostRevokedMessage ??
          'Execution host authorization unavailable',
        explicitRevocation: false
      }
    }
  }

  if (!input.ok) {
    const prefix = input.retryErrorPrefix ?? 'Execution host poll failed'
    const suffix = input.retryErrorSuffix ?? ''
    return {
      kind: 'retry-error',
      message: errorMessage
        ? `${prefix} (${input.status}: ${errorMessage})${suffix}`
        : `${prefix} (${input.status})${suffix}`
    }
  }

  return {
    kind: 'ok',
    payload: input.payload,
    revokedRunIds,
    ackRequiredRunIds: extracted.ackRequiredRunIds
  }
}
