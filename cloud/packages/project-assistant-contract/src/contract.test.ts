import { describe, expect, it } from 'vitest'
import {
  ApiErrorSchema,
  CapabilitiesSchema,
  ContextPatchSchema,
  GenerationStateSchema,
  IdentitySchema,
  MemoryRecallSchema,
  OperationSchemas,
  ProjectIdSchema,
  SubmitTurnSchema,
  SseEventIdSchema,
  formatSseEventId,
  TurnEventSchema,
  WatchTurnSchema
} from './index.js'

const id = '11111111-1111-4111-8111-111111111111'
const otherId = '22222222-2222-4222-8222-222222222222'
const submission = {
  conversationId: id,
  requestId: otherId,
  text: '记住首版范围',
  mode: { kind: 'chat' }
}

describe('project assistant wire boundary', () => {
  it('accepts JSON round trips and rejects caller-supplied authors or execution details', () => {
    expect(SubmitTurnSchema.parse(JSON.parse(JSON.stringify(submission))).text).toBe(
      submission.text
    )
    const original = '  保留原文\n'
    expect(SubmitTurnSchema.parse({ ...submission, text: original }).text).toBe(original)
    for (const extra of [
      { subject: id },
      { author: { kind: 'user', subject: id } },
      { url: 'https://example.com' },
      { cwd: '/tmp' },
      { sshHost: 'host' }
    ]) {
      expect(SubmitTurnSchema.safeParse({ ...submission, ...extra }).success).toBe(false)
    }
  })
  it('rejects malformed IDs, unknown modes, missing idempotency keys and oversized inputs', () => {
    expect(ProjectIdSchema.safeParse('project').success).toBe(false)
    for (const change of [
      { requestId: undefined },
      { mode: { kind: 'execute' } },
      { text: ' ' },
      { text: 'a'.repeat(48_001) }
    ]) {
      expect(SubmitTurnSchema.safeParse({ ...submission, ...change }).success).toBe(false)
    }
    expect(
      IdentitySchema.safeParse({
        kind: 'orca-cloud-user',
        issuer: 'https://auth.example.com',
        subject: id
      }).success
    ).toBe(false)
  })
  it('requires expected attempt and context versions for destructive or concurrent actions', () => {
    for (const operation of ['cancelTurn', 'retryTurn'] as const) {
      expect(
        OperationSchemas[operation].input.safeParse({ turnId: id, requestId: otherId }).success
      ).toBe(false)
      expect(
        OperationSchemas[operation].input.safeParse({
          turnId: id,
          requestId: otherId,
          expectedAttemptId: id
        }).success
      ).toBe(true)
    }
    expect(
      OperationSchemas.patchContext.input.safeParse({
        projectId: id,
        requestId: otherId,
        patch: [{ kind: 'remove', entryId: id, source: { kind: 'manual' } }]
      }).success
    ).toBe(false)
    expect(ContextPatchSchema.safeParse([]).success).toBe(false)
    expect(
      ContextPatchSchema.safeParse([{ kind: 'replace', text: 'new', source: { kind: 'manual' } }])
        .success
    ).toBe(false)
  })
  it('cannot represent successful recall when degraded or a completed attempt without a message', () => {
    expect(
      MemoryRecallSchema.parse({ kind: 'degraded', reason: 'unverified', records: [] }).kind
    ).toBe('degraded')
    expect(
      MemoryRecallSchema.safeParse({ kind: 'degraded', reason: 'unavailable', records: [{}] })
        .success
    ).toBe(false)
    expect(MemoryRecallSchema.safeParse({ kind: 'available', records: [] }).success).toBe(false)
    expect(GenerationStateSchema.safeParse({ kind: 'completed' }).success).toBe(false)
  })
  it('binds replay to a turn and rejects unknown event versions, unsafe or fractional sequences', () => {
    const cursor = { turnId: WatchTurnSchema.parse({ turnId: id }).turnId, sequence: 12 }
    expect(SseEventIdSchema.parse(formatSseEventId(cursor))).toEqual(cursor)
    for (const eventId of [
      `${id}:01`,
      `${id}:1.5`,
      `${id}:1e2`,
      `${id}:9007199254740992`,
      `${id}:-1`
    ]) {
      expect(SseEventIdSchema.safeParse(eventId).success).toBe(false)
    }
    expect(
      WatchTurnSchema.safeParse({ turnId: id, after: { turnId: otherId, sequence: 1 } }).success
    ).toBe(false)
    expect(
      WatchTurnSchema.parse({ turnId: id, after: { turnId: id, sequence: 0 } }).after?.sequence
    ).toBe(0)
    const event = {
      contractVersion: 1,
      turnId: id,
      attemptId: otherId,
      sequence: 1,
      event: { kind: 'state', state: { kind: 'queued' } }
    }
    expect(TurnEventSchema.safeParse(event).success).toBe(true)
    for (const sequence of [-1, 0, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(TurnEventSchema.safeParse({ ...event, sequence }).success).toBe(false)
    }
    expect(TurnEventSchema.safeParse({ ...event, contractVersion: 2 }).success).toBe(false)
  })
  it('does not promise unverified provider capability', () => {
    expect(
      CapabilitiesSchema.safeParse({
        contractVersion: 1,
        capabilitiesVersion: 1,
        model: { kind: 'supported' }
      }).success
    ).toBe(false)
    expect(
      ApiErrorSchema.parse({
        code: 'version-conflict',
        message: 'Context changed',
        retryable: false,
        currentVersion: 2
      }).currentVersion
    ).toBe(2)
  })
})
