import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { generationFixture, identity, ok } from '../../test-support/generation-database.js'
import { createGenerationDomain } from './generation-domain.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { readCompletedTurns } from './turn-events.js'

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'P05 PostgreSQL guarded commits',
  () => {
    let fixture: Awaited<ReturnType<typeof generationFixture>>
    beforeAll(async () => {
      fixture = await generationFixture()
    })
    afterAll(async () => {
      await fixture?.close()
    })
    async function streaming() {
      const { turn, ...rest } = await fixture.queued()
      const claim = ok(
        await fixture.domain.claim({
          identity,
          turnId: turn.id,
          workerId: 'writer',
          leaseMs: 30000
        })
      )
      const snapshot = await fixture.snapshot(turn)
      ok(await fixture.domain.commit({ claim, change: { kind: 'snapshot', snapshot } }))
      return { turn, claim, snapshot, ...rest }
    }
    it('persists cumulative checkpoints before replay, completes one assistant message and filters history by context version', async () => {
      const { turn, claim, snapshot } = await streaming()
      const checkpoint = ok(
        await fixture.domain.commit({
          claim,
          change: {
            kind: 'checkpoint',
            event: {
              kind: 'checkpoint',
              text: 'answer',
              state: { kind: 'streaming', snapshotId: snapshot.id, checkpoint: 0 }
            }
          }
        })
      )
      const replay = ok(
        await fixture.domain.readEvents({
          identity,
          input: { turnId: turn.id, after: { turnId: turn.id, sequence: checkpoint.sequence - 1 } }
        })
      )
      expect(replay.events[0]).toMatchObject({
        sequence: checkpoint.sequence,
        event: { text: 'answer', state: { checkpoint: checkpoint.sequence } }
      })
      ok(
        await fixture.domain.commit({
          claim,
          change: {
            kind: 'complete',
            text: 'answer',
            usage: { inputTokens: 10, outputTokens: 2 },
            plan: null
          }
        })
      )
      const completed = ok(await fixture.domain.getTurn({ identity, input: { turnId: turn.id } }))
      expect(completed.attempt.state.kind).toBe('completed')
      expect(completed.attempt.usage).toEqual({ inputTokens: 10, outputTokens: 2 })
      const messages = ok(
        await fixture.projects.listMessages({
          identity,
          input: { conversationId: turn.conversationId, limit: 100 }
        })
      ).items
      expect(messages.map((m) => m.author.kind)).toEqual(['user', 'assistant'])
      const history = (version: number) =>
        domainTransaction(fixture.database.applicationPool, (client) =>
          readCompletedTurns({
            client,
            identity,
            conversationId: turn.conversationId,
            contextVersion: version,
            beforeSequence: 100,
            limit: 10
          })
        )
      expect(await history(0)).toHaveLength(2)
      expect(await history(1)).toHaveLength(0)
      expect(
        await fixture.domain.commit({
          claim,
          change: {
            kind: 'complete',
            text: 'late',
            usage: { inputTokens: 1, outputTokens: 1 },
            plan: null
          }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'attempt-conflict' } })
    })
    it('rejects forged snapshots, incomplete final bodies, and checkpoint state escalation', async () => {
      const { turn, claim, snapshot } = await streaming()
      expect(
        await fixture.domain.commit({
          claim,
          change: {
            kind: 'complete',
            text: 'uncheckpointed',
            usage: { inputTokens: 1, outputTokens: 1 },
            plan: null
          }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'invalid-input' } })
      expect(
        await fixture.domain.commit({
          claim,
          change: {
            kind: 'checkpoint',
            event: { kind: 'state', state: { kind: 'completed', messageId: turn.messageId } }
          }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'invalid-input' } })
      const other = await fixture.queued()
      const otherClaim = ok(
        await fixture.domain.claim({
          identity,
          turnId: other.turn.id,
          workerId: 'other',
          leaseMs: 30000
        })
      )
      expect(
        await fixture.domain.commit({ claim: otherClaim, change: { kind: 'snapshot', snapshot } })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      expect(
        ok(
          await fixture.projects.listMessages({
            identity,
            input: { conversationId: turn.conversationId, limit: 100 }
          })
        ).items
      ).toHaveLength(1)
    })
    it('cancels after a partial checkpoint, prevents late writes and keeps sequences increasing across attempts', async () => {
      const { turn, claim, snapshot } = await streaming()
      const partial = ok(
        await fixture.domain.commit({
          claim,
          change: {
            kind: 'checkpoint',
            event: {
              kind: 'checkpoint',
              text: 'partial',
              state: { kind: 'streaming', snapshotId: snapshot.id, checkpoint: 0 }
            }
          }
        })
      )
      const stopped = ok(
        await fixture.domain.cancelTurn({
          identity,
          input: { turnId: turn.id, expectedAttemptId: turn.attempt.id, requestId: randomUUID() }
        })
      )
      expect(stopped.attempt.state).toEqual({ kind: 'cancelled', checkpoint: partial.sequence })
      expect(
        await fixture.domain.commit({
          claim,
          change: {
            kind: 'complete',
            text: 'partial',
            usage: { inputTokens: 1, outputTokens: 1 },
            plan: null
          }
        })
      ).toMatchObject({ kind: 'error' })
      const retry = ok(
        await fixture.domain.retryTurn({
          identity,
          input: { turnId: turn.id, expectedAttemptId: turn.attempt.id, requestId: randomUUID() }
        })
      )
      const events = ok(
        await fixture.domain.readEvents({ identity, input: { turnId: turn.id } })
      ).events
      expect(events.map((e) => e.sequence)).toEqual(events.map((_, i) => i + 1))
      expect(events.at(-1)).toMatchObject({
        attemptId: retry.attempt.id,
        event: { state: { kind: 'queued' } }
      })
    })
    it('commits context once per turn across explicit retry, while old generation cannot append late context', async () => {
      const { turn, project } = await fixture.queued()
      const claim = ok(
        await fixture.domain.claim({
          identity,
          turnId: turn.id,
          workerId: 'extractor',
          leaseMs: 30000
        })
      )
      const change = {
        kind: 'context',
        expectedVersion: 0,
        patch: [
          { kind: 'add', category: 'constraint', text: 'one user', source: { kind: 'manual' } }
        ]
      } as const
      const command = { ...change, patch: [...change.patch] }
      const first = ok(await fixture.domain.commit({ claim, change: command }))
      ok(
        await fixture.domain.cancelTurn({
          identity,
          input: { turnId: turn.id, expectedAttemptId: turn.attempt.id, requestId: randomUUID() }
        })
      )
      expect(await fixture.domain.commit({ claim, change: command })).toMatchObject({
        kind: 'error'
      })
      ok(
        await fixture.domain.retryTurn({
          identity,
          input: { turnId: turn.id, expectedAttemptId: turn.attempt.id, requestId: randomUUID() }
        })
      )
      const nextClaim = ok(
        await fixture.domain.claim({
          identity,
          turnId: turn.id,
          workerId: 'extractor-2',
          leaseMs: 30000
        })
      )
      expect(ok(await fixture.domain.commit({ claim: nextClaim, change: command }))).toEqual(first)
      expect(
        (
          await fixture.database.pool.query(
            'SELECT context_version::int FROM project_assistant.projects WHERE id=$1',
            [project.id]
          )
        ).rows
      ).toEqual([{ context_version: 1 }])
      expect(
        await fixture.domain.commit({
          claim: nextClaim,
          change: { ...command, expectedVersion: 1 }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'idempotency-conflict' } })
    })
    it('rolls back a snapshot hook on failure and refuses unwired capabilities', async () => {
      const { turn } = await fixture.queued()
      const claim = ok(
        await fixture.domain.claim({
          identity,
          turnId: turn.id,
          workerId: 'writer',
          leaseMs: 30000
        })
      )
      const snapshot = await fixture.snapshot(turn)
      const domain = createGenerationDomain({
        pool: fixture.database.applicationPool,
        hooks: {
          persistSnapshot: async (input) => {
            await fixture.hooks.persistSnapshot?.(input)
            throw new Error('failed')
          }
        }
      })
      expect(await domain.commit({ claim, change: { kind: 'snapshot', snapshot } })).toMatchObject({
        kind: 'error'
      })
      expect(
        (
          await fixture.database.pool.query(
            'SELECT id FROM project_assistant.p05_snapshot_fixture WHERE id=$1',
            [snapshot.id]
          )
        ).rows
      ).toHaveLength(0)
      expect(
        ok(await fixture.domain.getTurn({ identity, input: { turnId: turn.id } })).attempt.state
          .kind
      ).toBe('extracting')
      const unwired = createGenerationDomain({ pool: fixture.database.applicationPool })
      expect(await unwired.commit({ claim, change: { kind: 'snapshot', snapshot } })).toMatchObject(
        { kind: 'error', error: { code: 'unsupported-capability' } }
      )
    })
    it('rejects future, missing-history and foreign cursors; rejects cross-turn message FK', async () => {
      const { turn } = await fixture.queued(),
        other = await fixture.queued()
      expect(
        await fixture.domain.readEvents({
          identity,
          input: { turnId: turn.id, after: { turnId: turn.id, sequence: 99 } }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'cursor-expired' } })
      expect(
        await fixture.domain.readEvents({
          identity,
          input: { turnId: turn.id, after: { turnId: other.turn.id, sequence: 0 } }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'invalid-input' } })
      await expect(
        fixture.database.pool.query(
          'UPDATE project_assistant.turns SET message_id=$2 WHERE id=$1',
          [turn.id, other.turn.messageId]
        )
      ).rejects.toMatchObject({ code: '23503' })
    })
    it('rolls back a transaction whose notification hook outlasts its lease', async () => {
      const { turn } = await fixture.queued()
      const claim = ok(
        await fixture.domain.claim({
          identity,
          turnId: turn.id,
          workerId: 'slow-commit',
          leaseMs: 100
        })
      )
      const snapshot = await fixture.snapshot(turn)
      const domain = createGenerationDomain({
        pool: fixture.database.applicationPool,
        hooks: {
          ...fixture.hooks,
          recordChange: async (input) => {
            await fixture.hooks.recordChange?.(input)
            await delay(150)
          }
        }
      })
      expect(await domain.commit({ claim, change: { kind: 'snapshot', snapshot } })).toMatchObject({
        kind: 'error',
        error: { code: 'attempt-conflict' }
      })
      expect(
        (
          await fixture.database.pool.query(
            'SELECT id FROM project_assistant.p05_snapshot_fixture WHERE id=$1',
            [snapshot.id]
          )
        ).rows
      ).toHaveLength(0)
      expect(
        ok(await fixture.domain.getTurn({ identity, input: { turnId: turn.id } })).attempt.state
          .kind
      ).toBe('extracting')
      ok(await fixture.domain.recoverExpired())
    })
  }
)
