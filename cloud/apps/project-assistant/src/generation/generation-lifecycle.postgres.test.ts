import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readConversationContinuation } from '../conversation-history/conversation-history.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { readCompletedTurns } from './turn-events.js'
import { completedHistory } from '../project-context/snapshot-input.js'
import { createGenerationDomain } from './generation-domain.js'
import {
  generationFixture,
  identity,
  stranger,
  ok
} from '../../test-support/generation-database.js'

const databaseSuite = describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)
databaseSuite('P05 PostgreSQL lifecycle', () => {
  let fixture: Awaited<ReturnType<typeof generationFixture>>
  beforeAll(async () => {
    fixture = await generationFixture()
  })
  afterAll(async () => {
    await fixture?.close()
  })
  it('commits exactly one original message under concurrent duplicate sends; rejects changed input', async () => {
    const { conversation } = await fixture.conversation()
    const input = {
      conversationId: conversation.id,
      requestId: randomUUID(),
      text: '  original  ',
      mode: { kind: 'chat' } as const
    }
    const turns = await Promise.all(
      Array.from({ length: 8 }, () => fixture.domain.submitTurn({ identity, input }).then(ok))
    )
    expect(new Set(turns.map((t) => t.id)).size).toBe(1)
    expect(
      ok(
        await fixture.projects.listMessages({
          identity,
          input: { conversationId: conversation.id, limit: 100 }
        })
      ).items.map((m) => m.text)
    ).toEqual(['  original  '])
    expect(
      await fixture.domain.submitTurn({ identity, input: { ...input, text: 'other' } })
    ).toMatchObject({ kind: 'error', error: { code: 'idempotency-conflict' } })
    expect(
      await fixture.domain.submitTurn({ identity, input: { ...input, requestId: randomUUID() } })
    ).toMatchObject({ kind: 'error', error: { code: 'active-turn' } })
  })
  it('admits different speakers while the first runs, but claims and assembles their replies in room order', async () => {
    const { project } = await fixture.conversation()
    const room = ok(
      await fixture.projects.listConversations({ identity, input: { projectId: project.id } })
    ).items.find((item) => item.title === 'General')
    if (!room) throw new Error('Missing General room')
    await fixture.database.pool.query(
      "INSERT INTO project_assistant.project_members(project_id, subject, role) VALUES ($1,$2,'member')",
      [project.id, stranger.subject]
    )
    const domain = createGenerationDomain({
      pool: fixture.database.applicationPool,
      hooks: { ...fixture.hooks, piChatEnabled: true }
    })
    const send = (speaker: typeof identity, text: string) =>
      domain
        .submitTurn({
          identity: speaker,
          input: { conversationId: room.id, requestId: randomUUID(), text, mode: { kind: 'chat' } }
        })
        .then(ok)
    const first = await send(identity, 'First question')
    const claim = ok(
      await domain.claim({ identity, turnId: first.id, workerId: 'first', leaseMs: 30000 })
    )
    const second = await send(stranger, 'Second question')
    const claimSecond = () =>
      domain.claim({ identity: stranger, turnId: second.id, workerId: 'second', leaseMs: 30000 })
    expect(await claimSecond()).toMatchObject({ kind: 'error', error: { code: 'active-turn' } })
    const continuation = (beforeSequence: number) =>
      domainTransaction(fixture.database.applicationPool, (client) =>
        readConversationContinuation({ client, identity, conversationId: room.id, beforeSequence })
      )
    expect((await continuation(1)).history).toEqual([])
    const snapshot = await fixture.snapshot(first)
    ok(await domain.commit({ claim, change: { kind: 'snapshot', snapshot } }))
    ok(
      await domain.commit({
        claim,
        change: {
          kind: 'checkpoint',
          event: {
            kind: 'checkpoint',
            text: 'First answer',
            state: { kind: 'streaming', checkpoint: 0, snapshotId: snapshot.id }
          }
        }
      })
    )
    ok(
      await domain.commit({
        claim,
        change: {
          kind: 'complete',
          text: 'First answer',
          usage: { inputTokens: 1, outputTokens: 1 },
          plan: null
        }
      })
    )
    expect(ok(await claimSecond()).turnId).toBe(second.id)
    const { items } = ok(
      await fixture.projects.listMessages({
        identity: stranger,
        input: { conversationId: room.id }
      })
    )
    expect(items.map((item) => item.text)).toEqual([
      'First question',
      'Second question',
      'First answer'
    ])
    const current = items.find((item) => item.id === second.messageId)
    if (!current) throw new Error('Missing second message')
    expect(current.author).toMatchObject({ kind: 'user', subject: stranger.subject })
    const eligible = await domainTransaction(fixture.database.applicationPool, (client) =>
      readCompletedTurns({
        client,
        identity: stranger,
        conversationId: room.id,
        contextVersion: 0,
        beforeSequence: current.sequence,
        limit: 10
      })
    )
    expect((await continuation(current.sequence)).history.map((message) => message.text)).toEqual([
      'First question',
      'First answer'
    ])
    expect(
      completedHistory(eligible, eligible, current)
        .flat()
        .map((item) => item.text)
    ).toEqual(['First question', 'First answer'])
  })
  it('serializes claims and fences old worker, old stop, and duplicate retries', async () => {
    const { turn } = await fixture.queued()
    const attempts = await Promise.all(
      ['worker-a', 'worker-b'].map((workerId) =>
        fixture.domain.claim({ identity, turnId: turn.id, workerId, leaseMs: 30000 })
      )
    )
    expect(attempts.filter((r) => r.kind === 'ok')).toHaveLength(1)
    const won = attempts.find((r) => r.kind === 'ok')
    if (!won || won.kind !== 'ok') throw new Error('No claim')
    const stopped = ok(
      await fixture.domain.cancelTurn({
        identity,
        input: { turnId: turn.id, expectedAttemptId: turn.attempt.id, requestId: randomUUID() }
      })
    )
    expect(stopped.attempt.state.kind).toBe('cancelled')
    const request = { turnId: turn.id, expectedAttemptId: turn.attempt.id, requestId: randomUUID() }
    const [firstRetry, secondRetry] = await Promise.all([
      fixture.domain.retryTurn({ identity, input: request }),
      fixture.domain.retryTurn({ identity, input: request })
    ])
    expect(ok(firstRetry).attempt).toEqual(ok(secondRetry).attempt)
    expect(ok(firstRetry).attempt.number).toBe(2)
    expect(
      await fixture.domain.cancelTurn({ identity, input: { ...request, requestId: randomUUID() } })
    ).toMatchObject({ kind: 'error', error: { code: 'attempt-conflict' } })
    expect(await fixture.domain.renew({ claim: won.value, leaseMs: 30000 })).toMatchObject({
      kind: 'error',
      error: { code: 'attempt-conflict' }
    })
    expect(
      ok(
        await fixture.projects.listMessages({
          identity,
          input: { conversationId: turn.conversationId, limit: 100 }
        })
      ).items
    ).toHaveLength(1)
  })
  it('recovers expired claims without automatic retry and rejects late writes', async () => {
    const { turn } = await fixture.queued()
    const claim = ok(
      await fixture.domain.claim({
        identity,
        turnId: turn.id,
        workerId: 'dead-worker',
        leaseMs: 30000
      })
    )
    await fixture.database.pool.query(
      "UPDATE project_assistant.generation_attempts SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
      [claim.attemptId]
    )
    expect(ok(await fixture.domain.recoverExpired()).recovered).toBe(1)
    expect(ok(await fixture.domain.recoverExpired()).recovered).toBe(0)
    expect(
      ok(await fixture.domain.getTurn({ identity, input: { turnId: turn.id } })).attempt.state
    ).toMatchObject({ kind: 'interrupted', reason: 'lease-expired' })
    expect(await fixture.domain.renew({ claim, leaseMs: 30000 })).toMatchObject({
      kind: 'error',
      error: { code: 'attempt-conflict' }
    })
  })
  it('blocks archive and old-turn retry while another turn is active', async () => {
    const { project, turn } = await fixture.queued()
    const archive = {
      projectId: project.id,
      expectedRevision: 1,
      requestId: randomUUID(),
      change: { kind: 'archive' } as const
    }
    expect(await fixture.projects.updateProject({ identity, input: archive })).toMatchObject({
      kind: 'error',
      error: { code: 'active-turn' }
    })
    ok(
      await fixture.domain.cancelTurn({
        identity,
        input: { turnId: turn.id, expectedAttemptId: turn.attempt.id, requestId: randomUUID() }
      })
    )
    const next = ok(
      await fixture.domain.submitTurn({
        identity,
        input: {
          conversationId: turn.conversationId,
          requestId: randomUUID(),
          text: 'next',
          mode: { kind: 'chat' }
        }
      })
    )
    expect(
      await fixture.domain.retryTurn({
        identity,
        input: { turnId: turn.id, expectedAttemptId: turn.attempt.id, requestId: randomUUID() }
      })
    ).toMatchObject({ kind: 'error', error: { code: 'active-turn' } })
    ok(
      await fixture.domain.cancelTurn({
        identity,
        input: { turnId: next.id, expectedAttemptId: next.attempt.id, requestId: randomUUID() }
      })
    )
    expect(ok(await fixture.projects.updateProject({ identity, input: archive })).status).toBe(
      'archived'
    )
    expect(
      await fixture.domain.retryTurn({
        identity,
        input: { turnId: next.id, expectedAttemptId: next.attempt.id, requestId: randomUUID() }
      })
    ).toMatchObject({ kind: 'error', error: { code: 'project-archived' } })
  })
  it('isolates access, replay, subscription and revoked members', async () => {
    const { turn, project } = await fixture.queued()
    expect(
      await fixture.domain.getTurn({ identity: stranger, input: { turnId: turn.id } })
    ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    expect(
      await fixture.domain.readEvents({ identity: stranger, input: { turnId: turn.id } })
    ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    const claim = ok(
      await fixture.domain.claim({ identity, turnId: turn.id, workerId: 'revoked', leaseMs: 30000 })
    )
    await fixture.database.pool.query(
      "UPDATE project_assistant.project_members SET status='revoked' WHERE project_id=$1",
      [project.id]
    )
    expect(await fixture.domain.renew({ claim, leaseMs: 30000 })).toMatchObject({
      kind: 'error',
      error: { code: 'not-found' }
    })
    expect(await fixture.domain.readEvents({ identity, input: { turnId: turn.id } })).toMatchObject(
      { kind: 'error', error: { code: 'not-found' } }
    )
  })
  it('rolls back original text and turn when the transaction notification hook fails', async () => {
    const { conversation } = await fixture.conversation()
    const domain = createGenerationDomain({
      pool: fixture.database.applicationPool,
      hooks: {
        recordChange: async () => {
          throw new Error('notification unavailable')
        }
      }
    })
    expect(
      await domain.submitTurn({
        identity,
        input: {
          conversationId: conversation.id,
          requestId: randomUUID(),
          text: 'must roll back',
          mode: { kind: 'chat' }
        }
      })
    ).toMatchObject({ kind: 'error' })
    expect(
      ok(
        await fixture.projects.listMessages({
          identity,
          input: { conversationId: conversation.id, limit: 100 }
        })
      ).items
    ).toHaveLength(0)
    expect(
      (
        await fixture.database.pool.query(
          'SELECT 1 FROM project_assistant.turns WHERE conversation_id=$1',
          [conversation.id]
        )
      ).rows
    ).toHaveLength(0)
  })
})
