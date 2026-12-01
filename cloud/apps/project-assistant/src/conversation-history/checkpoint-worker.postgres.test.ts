import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkpointDatabase } from '../../test-support/checkpoint-database.js'
import { contextIdentity as identity } from '../../test-support/project-context-database.js'
import { createCheckpointWorker } from './checkpoint-worker.js'
import { CheckpointSchema, type CheckpointContent } from './checkpoint-contract.js'
import type { CheckpointModel } from './checkpoint-model.js'

const signal = new AbortController().signal
const counts: CheckpointModel['countTokens'] = async () => ({
  kind: 'ok',
  value: { tokens: 1000, counterVersion: 'fixture' }
})
const summarize: CheckpointModel['summarize'] = async ({ input }) => {
  const value: unknown = JSON.parse(input.messages[0]?.content ?? '')
  const parsed = (await import('zod')).z
    .object({
      previous: CheckpointSchema.nullable(),
      completedTurns: (await import('zod')).z.array(
        (await import('./checkpoint-contract.js')).CompletionEventSchema
      )
    })
    .parse(value)
  const first = parsed.completedTurns[0]?.messages[0]
  const last = parsed.completedTurns.at(-1)?.messages[0]
  if (!first || !last) throw new Error('No source')
  const content: CheckpointContent = {
    goal: parsed.previous?.content.goal ?? [
      { text: first.text, sources: [{ messageId: first.id, quote: first.text }] }
    ],
    progress: [],
    next: [{ text: last.text, sources: [{ messageId: last.id, quote: last.text }] }],
    open: [],
    facts: [{ messageId: last.id, quote: last.text }]
  }
  return content
}

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'durable conversation checkpoint worker',
  () => {
    let db: Awaited<ReturnType<typeof checkpointDatabase>>
    beforeAll(async () => {
      db = await checkpointDatabase()
    })
    afterAll(async () => {
      await db?.close()
    })
    const worker = (model: CheckpointModel = { countTokens: counts, summarize }) =>
      createCheckpointWorker({
        pool: db.applicationPool,
        issuer: identity.issuer,
        modelName: 'fixture',
        model: () => model
      })
    const urgent = () =>
      db.pool.query(
        'UPDATE project_assistant.conversation_checkpoint_state SET urgent=true,next_attempt_at=clock_timestamp() WHERE conversation_id=$1',
        [db.first.conversation.id]
      )

    it('continues beyond 100 turns through repeated bounded compression and survives a worker restart', async () => {
      for (let i = 0; i < 113; i++) {
        const turn = await db.send(
          i === 0 ? 'Goal: deliver the migration' : `Next step ${i}; latest budget ${i}`
        )
        await db.finish(turn)
        if (i % 13 === 12) expect(await worker().runOnce(signal)).toBe(true)
      }
      const result = await db.continuation()
      expect(result.hasMore).toBe(false)
      expect(result.checkpoint?.content.goal[0]?.text).toBe('Goal: deliver the migration')
      expect(result.history.at(-2)?.text).toContain('latest budget 112')
      const calls = await db.pool.query(
        'SELECT count(*) FROM project_assistant.conversation_checkpoints'
      )
      expect(Number(calls.rows[0]?.count)).toBeGreaterThan(5)
    }, 60000)

    it('includes a late successful retry whose question precedes the existing summary cursor', async () => {
      const early = await db.send('Earlier failed requirement: preserve 731')
      const claim = await db.generation.claim({
        identity,
        turnId: early.turnId,
        workerId: 'early',
        leaseMs: 300_000
      })
      if (claim.kind !== 'ok') throw new Error('No claim')
      await db.generation.fail({
        claim: claim.value,
        error: { code: 'model-failed', message: 'Test model failure', retryable: true }
      })
      const later = await db.send('Later successful requirement')
      await db.finish(later)
      await urgent()
      expect(await worker().runOnce(signal)).toBe(true)
      const retried = await db.generation.retryTurn({
        identity,
        input: {
          turnId: early.turnId,
          expectedAttemptId: early.attemptId,
          requestId: crypto.randomUUID()
        }
      })
      if (retried.kind !== 'ok') throw new Error('No retry')
      await db.finish({ ...early, attemptId: retried.value.attempt.id })
      expect((await db.continuation()).history.some((m) => m.text.includes('731'))).toBe(true)
      await urgent()
      expect(await worker().runOnce(signal)).toBe(true)
      expect((await db.continuation()).checkpoint?.content.facts[0]?.quote).toContain('731')
    })

    it('rejects a second worker and an old result after source withdrawal', async () => {
      const source = await db.send('withdraw this source')
      await db.finish(source)
      await urgent()
      let entered: () => void = () => {}
      let release: () => void = () => {}
      const started = new Promise<void>((resolve) => {
        entered = resolve
      })
      const blocked = new Promise<void>((resolve) => {
        release = resolve
      })
      const pending = worker({
        countTokens: counts,
        summarize: async (request) => {
          entered()
          await blocked
          return summarize(request)
        }
      }).runOnce(signal)
      await started
      expect(await worker().runOnce(signal)).toBe(false)
      await db.pool.query(
        'INSERT INTO project_assistant.withdrawn_messages(message_id) VALUES($1)',
        [source.message.id]
      )
      release()
      expect(await pending).toBe(false)
      expect((await db.continuation()).checkpoint).toBeNull()
      expect((await db.continuation()).history.some((m) => m.id === source.message.id)).toBe(false)
    })

    it('publishes a valid batch despite a normal append, leaving the new completion requested', async () => {
      await urgent()
      let entered = () => {},
        release = () => {}
      const started = new Promise<void>((resolve) => {
        entered = resolve
      })
      const blocked = new Promise<void>((resolve) => {
        release = resolve
      })
      const pending = worker({
        countTokens: counts,
        summarize: async (request) => {
          entered()
          await blocked
          return summarize(request)
        }
      }).runOnce(signal)
      await started
      const appended = await db.send('Normal append while compaction is in flight')
      await db.finish(appended)
      release()
      expect(await pending).toBe(true)
      const state = (
        await db.pool.query(
          'SELECT cursor,requested FROM project_assistant.conversation_checkpoint_state WHERE conversation_id=$1',
          [db.first.conversation.id]
        )
      ).rows[0]
      const event = (
        await db.pool.query(
          'SELECT id FROM project_assistant.conversation_completion_events WHERE turn_id=$1',
          [appended.turnId]
        )
      ).rows[0]
      expect(state?.requested).toBe(true)
      expect(Number(event?.id)).toBeGreaterThan(Number(state?.cursor))
    })

    it('refuses an expired worker after a replacement worker has published', async () => {
      await urgent()
      let entered = () => {},
        release = () => {}
      const started = new Promise<void>((resolve) => {
        entered = resolve
      })
      const blocked = new Promise<void>((resolve) => {
        release = resolve
      })
      const pending = worker({
        countTokens: counts,
        summarize: async (request) => {
          entered()
          await blocked
          return summarize(request)
        }
      }).runOnce(signal)
      await started
      await db.pool.query(
        "UPDATE project_assistant.conversation_checkpoint_state SET lease_until=clock_timestamp()-interval '1 second' WHERE conversation_id=$1",
        [db.first.conversation.id]
      )
      expect(await worker().runOnce(signal)).toBe(true)
      const replacement = (await db.continuation()).checkpoint
      release()
      expect(await pending).toBe(false)
      expect((await db.continuation()).checkpoint).toEqual(replacement)
    })

    it('does not publish failed, truncated, forged, or cancelled summaries', async () => {
      await urgent()
      const previous = (await db.continuation()).checkpoint
      expect(
        await worker({
          countTokens: counts,
          summarize: async () => {
            throw new Error('length')
          }
        }).runOnce(signal)
      ).toBe(false)
      expect((await db.continuation()).checkpoint).toEqual(previous)
      await urgent()
      expect(
        await worker({
          countTokens: counts,
          summarize: async () => ({
            goal: [],
            progress: [],
            next: [],
            open: [],
            facts: [{ messageId: crypto.randomUUID(), quote: 'forged' }]
          })
        }).runOnce(signal)
      ).toBe(false)
      const cancelled = AbortSignal.abort()
      await urgent()
      expect(await worker().runOnce(cancelled)).toBe(false)
      expect((await db.continuation()).checkpoint).toEqual(previous)
    })

    it('stops retrying a failed checkpoint until new work is requested', async () => {
      const turn = await db.send('New work after repeated failures')
      await db.finish(turn)
      await db.pool.query(
        'UPDATE project_assistant.conversation_checkpoint_state SET consecutive_failures=0 WHERE conversation_id=$1',
        [db.first.conversation.id]
      )
      const failing = worker({
        countTokens: counts,
        summarize: async () => {
          throw new Error('invalid summary')
        }
      })
      for (let attempt = 0; attempt < 5; attempt++) {
        await urgent()
        expect(await failing.runOnce(signal)).toBe(false)
      }
      await urgent()
      expect(await worker().runOnce(signal)).toBe(false)
      await db.finish(await db.send('More context for a fresh checkpoint'))
      await urgent()
      expect(await worker().runOnce(signal)).toBe(true)
    })
  }
)
