import {
  classifyExecutionHostHttpResponse,
  parseExecutionHostJsonSafe,
  revocationStopEvidence,
  revokedRunCodes,
  type ExecutionHostControlKind,
  type ExecutionHostResponseClassification
} from '../shared/project-assistant/execution-host-revocation-classifier'

export type WorkerRequestKind = ExecutionHostControlKind
export type WorkerResponseClassification = ExecutionHostResponseClassification

export { revocationStopEvidence, revokedRunCodes }
export const parseJsonSafe = parseExecutionHostJsonSafe

const DEFAULT_CLI_HOST_REVOKED_MESSAGE =
  'Host authorization is unavailable. Check the project and use --force to pair a new connection.'

export function buildCliCapabilitiesPayload(input: {
  base: { agents: string[]; checkedAt: string }
  rework: boolean
  includeProtocolCapabilities: boolean
  readyRepositoryIds?: readonly string[]
}): Record<string, unknown> {
  return {
    ...input.base,
    ...(input.rework && { rework: true }),
    ...(input.includeProtocolCapabilities && {
      hostKind: 'cli' as const,
      dispatchProtocolV2: true,
      ...(input.readyRepositoryIds && input.readyRepositoryIds.length > 0
        ? { readyRepositoryIds: [...input.readyRepositoryIds].slice(0, 100) }
        : {})
    })
  }
}

export function classifyWorkerHttpResponse(input: {
  requestKind: WorkerRequestKind
  requestRunId?: string
  status: number
  ok: boolean
  payload: unknown
  hasCapabilities: boolean
}): WorkerResponseClassification {
  return classifyExecutionHostHttpResponse({
    requestKind: input.requestKind,
    requestRunId: input.requestRunId,
    status: input.status,
    ok: input.ok,
    payload: input.payload,
    allowLegacyFallback: input.hasCapabilities,
    treatInvalidInputAsHostRevoked: true,
    defaultHostRevokedMessage: DEFAULT_CLI_HOST_REVOKED_MESSAGE,
    defaultRunRevokedMessage: 'Run revoked before completion.',
    retryErrorPrefix: 'Host service unavailable',
    retryErrorSuffix: '.'
  })
}
