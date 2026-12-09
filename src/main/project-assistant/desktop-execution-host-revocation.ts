import {
  classifyExecutionHostHttpResponse,
  parseExecutionHostJsonSafe,
  revocationStopEvidence,
  revokedRunCodes,
  type ExecutionHostControlKind
} from '../../shared/project-assistant/execution-host-revocation-classifier'

export type DesktopHostControlKind = ExecutionHostControlKind

export type DesktopControlResponseClassification =
  | {
      kind: 'ok'
      payload: unknown
      heartbeatAt: string
      revokedRunIds: string[]
      ackRequiredRunIds: string[]
    }
  | { kind: 'retry-legacy' }
  | {
      kind: 'run-revoked'
      code: string
      message: string
      runIds: string[]
      verifyHost: boolean
      requiresAck: boolean
    }
  | {
      kind: 'host-revoked'
      code: string
      message: string
      clearCredential: boolean
      explicitRevocation: boolean
    }
  | { kind: 'retry-error'; message: string }

export { revocationStopEvidence, revokedRunCodes }
export const parseHostJsonSafe = parseExecutionHostJsonSafe

export function classifyDesktopHostResponse(input: {
  requestKind: DesktopHostControlKind
  requestRunId?: string
  status: number
  ok: boolean
  payload: unknown
  legacyCapabilitiesOnly?: boolean
}): DesktopControlResponseClassification {
  const isHostLevel =
    input.requestKind === 'poll' || (input.requestKind === 'heartbeat' && !input.requestRunId)
  const classified = classifyExecutionHostHttpResponse({
    requestKind: input.requestKind,
    requestRunId: input.requestRunId,
    status: input.status,
    ok: input.ok,
    payload: input.payload,
    allowLegacyFallback: isHostLevel && !input.legacyCapabilitiesOnly,
    defaultHostRevokedMessage: 'Execution host authorization unavailable',
    defaultRunRevokedMessage: 'Execution run revoked before completion',
    retryErrorPrefix: 'Execution host poll failed'
  })
  if (classified.kind === 'legacy-protocol') {
    return { kind: 'retry-legacy' }
  }
  if (classified.kind === 'host-revoked') {
    return {
      ...classified,
      clearCredential: true
    }
  }
  if (classified.kind === 'ok') {
    return {
      ...classified,
      heartbeatAt: new Date().toISOString()
    }
  }
  return classified
}
