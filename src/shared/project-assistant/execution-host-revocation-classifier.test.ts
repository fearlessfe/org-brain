import { describe, expect, it } from 'vitest'
import {
  classifyExecutionHostHttpResponse,
  parseExecutionHostJsonSafe,
  revocationStopEvidence,
  revokedRunCodes
} from './execution-host-revocation-classifier'

const RUN_A = '11111111-1111-4111-8111-111111111111'
const RUN_B = '22222222-2222-4222-8222-222222222222'

describe('execution-host-revocation-classifier', () => {
  it('distinguishes explicit host revocation from plain stale 404 eviction', () => {
    const explicit403 = classifyExecutionHostHttpResponse({
      requestKind: 'poll',
      status: 403,
      ok: false,
      payload: { error: { code: 'host-revoked', message: 'Host revoked by owner' } },
      allowLegacyFallback: true
    })
    expect(explicit403).toEqual({
      kind: 'host-revoked',
      code: 'host-revoked',
      message: 'Host revoked by owner',
      explicitRevocation: true
    })

    const explicit410 = classifyExecutionHostHttpResponse({
      requestKind: 'poll',
      status: 410,
      ok: false,
      payload: { error: { code: 'project-archived', message: 'Project archived' } },
      allowLegacyFallback: true
    })
    expect(explicit410).toEqual({
      kind: 'host-revoked',
      code: 'project-archived',
      message: 'Project archived',
      explicitRevocation: true
    })

    const payloadHostStatus = classifyExecutionHostHttpResponse({
      requestKind: 'complete',
      requestRunId: RUN_A,
      status: 200,
      ok: true,
      payload: { ok: true, hostStatus: 'revoked', message: 'Host retired' },
      allowLegacyFallback: false
    })
    expect(payloadHostStatus).toEqual({
      kind: 'host-revoked',
      code: 'host-revoked',
      message: 'Host retired',
      explicitRevocation: true
    })

    const plain404 = classifyExecutionHostHttpResponse({
      requestKind: 'poll',
      status: 404,
      ok: false,
      payload: parseExecutionHostJsonSafe('not found'),
      allowLegacyFallback: true
    })
    expect(plain404).toEqual({
      kind: 'host-revoked',
      code: 'http-404',
      message: 'Execution host authorization unavailable',
      explicitRevocation: false
    })
  })

  it('extracts per-run abort lists, per-run revocation codes, and verifyHost flags', () => {
    const payload = {
      job: null,
      abortRunIds: [RUN_A],
      revokedRuns: [
        { runId: RUN_A, code: 'room-access-revoked' },
        { runId: RUN_B, code: 'cancelled' }
      ],
      requiresAck: true
    }
    const okPoll = classifyExecutionHostHttpResponse({
      requestKind: 'poll',
      status: 200,
      ok: true,
      payload,
      allowLegacyFallback: true
    })
    expect(okPoll).toEqual({
      kind: 'ok',
      payload,
      revokedRunIds: [RUN_A, RUN_B],
      ackRequiredRunIds: [RUN_A, RUN_B]
    })
    expect(Object.fromEntries(revokedRunCodes(payload))).toEqual({
      [RUN_A]: 'room-access-revoked',
      [RUN_B]: 'cancelled'
    })
    expect(revocationStopEvidence('room-access-revoked')).toBe(
      'Stopped locally after revocation: room-access-revoked'
    )

    const observe403RunCode = classifyExecutionHostHttpResponse({
      requestKind: 'observe',
      requestRunId: RUN_A,
      status: 403,
      ok: false,
      payload: { error: { code: 'room-access-revoked', message: 'Room access revoked' } },
      allowLegacyFallback: false
    })
    expect(observe403RunCode).toEqual({
      kind: 'run-revoked',
      code: 'room-access-revoked',
      message: 'Room access revoked',
      runIds: [RUN_A],
      verifyHost: false,
      requiresAck: false
    })

    const observe404NotFound = classifyExecutionHostHttpResponse({
      requestKind: 'observe',
      requestRunId: RUN_A,
      status: 404,
      ok: false,
      payload: { error: { code: 'not-found', message: 'Run missing' } },
      allowLegacyFallback: false
    })
    expect(observe404NotFound).toEqual({
      kind: 'run-revoked',
      code: 'not-found',
      message: 'Run missing',
      runIds: [RUN_A],
      verifyHost: true,
      requiresAck: false
    })
  })

  it('handles legacy 400 capability fallback and transient 409 retry conflicts', () => {
    expect(
      classifyExecutionHostHttpResponse({
        requestKind: 'poll',
        status: 400,
        ok: false,
        payload: { error: { code: 'invalid-input', message: 'Unrecognized key' } },
        allowLegacyFallback: true
      })
    ).toEqual({ kind: 'legacy-protocol' })

    expect(
      classifyExecutionHostHttpResponse({
        requestKind: 'poll',
        status: 409,
        ok: false,
        payload: { error: { code: 'version-conflict', message: 'Retry poll' } },
        allowLegacyFallback: false
      })
    ).toEqual({
      kind: 'retry-error',
      message: 'Execution host poll failed (409: Retry poll)'
    })
  })
})
