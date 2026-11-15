import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkpointDatabase } from '../../test-support/checkpoint-database.js'
import {
  contextIdentity as identity,
  otherContextIdentity as other,
  contextOk as ok
} from '../../test-support/project-context-database.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { requireProject } from '../project-domain/project-access.js'
import { createContextSnapshotPort } from '../project-context/context-snapshot.js'
import { persistContextSnapshot } from '../project-context/context-snapshot-store.js'
import {
  CONTINUATION_TEMPLATE_VERSION,
  fingerprintModelInput
} from '../project-context/snapshot-input.js'
import { readConversationContinuation } from './conversation-history.js'
import { createCheckpointWorker } from './checkpoint-worker.js'
import { CompletionEventSchema } from './checkpoint-contract.js'
import { z } from 'zod'

const signal = new AbortController().signal

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'checkpoint input authority and budgets',
  () => {
    let db: Awaited<ReturnType<typeof checkpointDatabase>>
    beforeEach(async () => {
      db = await checkpointDatabase()
    })
    afterEach(async () => {
      await db?.close()
    })
    async function compact() {
      await db.pool.query(
        'UPDATE project_assistant.conversation_checkpoint_state SET urgent=true WHERE conversation_id=$1',
        [db.first.conversation.id]
      )
      expect(
        await createCheckpointWorker({
          pool: db.applicationPool,
          issuer: identity.issuer,
          modelName: 'fixture',
          model: () => ({
            countTokens: async () => ({
              kind: 'ok',
              value: { tokens: 100, counterVersion: 'fixture' }
            }),
            summarize: async ({ input }) => {
              const event = z
                .object({ completedTurns: z.array(CompletionEventSchema) })
                .parse(JSON.parse(input.messages[0]?.content ?? '')).completedTurns[0]
              if (!event) throw new Error('Missing source')
              return {
                goal: [
                  {
                    text: event.messages[0].text,
                    sources: [{ messageId: event.messages[0].id, quote: event.messages[0].text }]
                  }
                ],
                progress: [],
                next: [],
                open: [],
                facts: []
              }
            }
          })
        }).runOnce(signal)
      ).toBe(true)
    }
    async function assemble(budget = 24000, existing?: Awaited<ReturnType<typeof db.send>>) {
      const current = existing ?? (await db.send('Continue'))
      const source = await db.continuation(current.message.sequence)
      const port = createContextSnapshotPort({
        conversation: current.conversation,
        model: {
          countTokens: async ({ input }) => ({
            kind: 'ok',
            value: { tokens: JSON.stringify(input).length, counterVersion: 'fixture' }
          })
        },
        readProject: (input) =>
          domainTransaction(db.applicationPool, (client) => requireProject({ ...input, client })),
        readCompletedTurns: async () => {
          throw new Error('Must use canonical continuation')
        },
        readContinuation: (input) =>
          domainTransaction(db.applicationPool, (client) =>
            readConversationContinuation({ ...input, client })
          )
      })
      return port.assemble({
        identity,
        projectId: current.project.id,
        attemptId: current.attemptId,
        context: ok(
          await db.contextDomain.getContext({ identity, input: { projectId: current.project.id } })
        ),
        memory: { kind: 'degraded', reason: 'unavailable', records: [] },
        history: source.history,
        continuation: { checkpoint: source.checkpoint, hasMore: source.hasMore },
        currentMessage: current.message,
        plan: null,
        model: 'fixture',
        templateVersion: CONTINUATION_TEMPLATE_VERSION,
        budget: { inputTokens: budget, contextTokens: budget, outputTokens: 100 },
        signal
      })
    }
    const save = (snapshot: Parameters<typeof persistContextSnapshot>[0]['snapshot']) =>
      domainTransaction(db.applicationPool, (client) =>
        persistContextSnapshot({ client, identity, snapshot })
      )

    it('counts the checkpoint and preserves strict legacy snapshot shape; refuses a rehashed forgery', async () => {
      const original = await db.send('Goal: build Vue with budget 731')
      await db.finish(original)
      await compact()
      const snapshot = ok(await assemble())
      expect(snapshot.input.messages[0]?.content).toContain('budget 731')
      expect(snapshot.budget.countedInputTokens).toBe(JSON.stringify(snapshot.input).length)
      const forged = structuredClone(snapshot)
      const first = forged.input.messages[0]
      if (!first) throw new Error('Missing envelope')
      first.content = first.content.replace('budget 731', 'budget 999')
      forged.inputFingerprint = fingerprintModelInput(forged.input)
      await expect(save(forged)).rejects.toMatchObject({ detail: { code: 'invalid-input' } })
      expect(await save(snapshot)).toEqual(snapshot)
      expect(
        (
          await db.pool.query(
            'SELECT checkpoint_id FROM project_assistant.snapshot_checkpoints WHERE snapshot_id=$1',
            [snapshot.id]
          )
        ).rowCount
      ).toBe(1)
    })

    it('retains old raw conversation across a background change using current authorization', async () => {
      const original = await db.send('Previous plan used React')
      await db.finish(original)
      await db.contextDomain.patchContext({
        identity,
        input: {
          projectId: original.project.id,
          requestId: crypto.randomUUID(),
          expectedVersion: 0,
          patch: [
            { kind: 'add', category: 'decision', text: 'Now use Vue', source: { kind: 'manual' } }
          ]
        }
      })
      const snapshot = ok(await assemble())
      expect(snapshot.history[0]?.text).toBe('Previous plan used React')
      expect(snapshot.context.entries[0]?.text).toBe('Now use Vue')
      expect(await save(snapshot)).toEqual(snapshot)
      await db.pool.query(
        "UPDATE project_assistant.project_members SET status='revoked' WHERE project_id=$1",
        [original.project.id]
      )
      await expect(save(snapshot)).rejects.toMatchObject({ detail: { code: 'not-found' } })
    })

    it('fails instead of dropping uncovered old turns when the input is too large', async () => {
      const original = await db.send('Old source '.repeat(500))
      await db.finish(original)
      expect(await assemble(5000)).toMatchObject({
        kind: 'error',
        error: { code: 'input-too-large' }
      })
    })

    it('retries an early failed question using already completed later discussion', async () => {
      const early = await db.send('Earlier failed request')
      const claim = ok(
        await db.generation.claim({
          identity,
          turnId: early.turnId,
          workerId: 'early',
          leaseMs: 300000
        })
      )
      ok(
        await db.generation.fail({
          claim,
          error: { code: 'model-failed', message: 'Synthetic failure', retryable: true }
        })
      )
      const later = await db.send('Later completed discussion')
      await db.finish(later)
      const retry = ok(
        await db.generation.retryTurn({
          identity,
          input: {
            turnId: early.turnId,
            expectedAttemptId: early.attemptId,
            requestId: crypto.randomUUID()
          }
        })
      )
      const snapshot = ok(await assemble(24000, { ...early, attemptId: retry.attempt.id }))
      expect(snapshot.history[0]?.text).toBe('Later completed discussion')
      expect(await save(snapshot)).toEqual(snapshot)
    })

    it('blocks streaming checkpoints and lease renewal after a summarized source is withdrawn', async () => {
      const original = await db.send('Source used by the pending answer')
      await db.finish(original)
      await compact()
      const snapshot = ok(await assemble())
      const claim = ok(
        await db.generation.claim({
          identity,
          turnId: snapshot.currentMessage.turnId,
          workerId: 'stale-source',
          leaseMs: 300000
        })
      )
      ok(await db.generation.commit({ claim, change: { kind: 'snapshot', snapshot } }))
      await db.pool.query(
        'INSERT INTO project_assistant.withdrawn_messages(message_id) VALUES($1)',
        [original.message.id]
      )
      expect(
        (
          await db.applicationPool.query(
            'SELECT payload FROM project_assistant.context_snapshots WHERE id=$1',
            [snapshot.id]
          )
        ).rows
      ).toHaveLength(0)
      expect(await db.generation.renew({ claim, leaseMs: 300000 })).toMatchObject({
        kind: 'error',
        error: { code: 'not-found' }
      })
      expect(
        await db.generation.commit({
          claim,
          change: {
            kind: 'checkpoint',
            event: {
              kind: 'checkpoint',
              text: 'Late answer',
              state: { kind: 'streaming', snapshotId: snapshot.id, checkpoint: 0 }
            }
          }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    })

    it('rejects an assembled checkpoint after withdrawal and denies a foreign reader', async () => {
      const original = await db.send('Private task requirement')
      await db.finish(original)
      await compact()
      const snapshot = ok(await assemble())
      await expect(
        domainTransaction(db.applicationPool, (client) =>
          readConversationContinuation({
            client,
            identity: other,
            conversationId: original.conversation.id,
            beforeSequence: 1000
          })
        )
      ).rejects.toMatchObject({ detail: { code: 'not-found' } })
      await db.pool.query(
        'INSERT INTO project_assistant.withdrawn_messages(message_id) VALUES($1)',
        [original.message.id]
      )
      await expect(save(snapshot)).rejects.toMatchObject({ detail: { code: 'invalid-input' } })
    })
  }
)
