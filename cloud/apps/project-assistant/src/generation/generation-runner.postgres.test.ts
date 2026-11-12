import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { generationFixture, identity, ok } from '../../test-support/generation-database.js'
import { createGenerationRunner } from './generation-runner.js'
import type { ModelStreamEvent } from '../ports/model.js'
import { createGenerationDomain } from './generation-domain.js'

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'P05 PostgreSQL model runner',
  () => {
    let fixture: Awaited<ReturnType<typeof generationFixture>>
    beforeAll(async () => {
      fixture = await generationFixture()
    })
    afterAll(async () => {
      await fixture?.close()
    })
    it('executes one model call for competing workers and replay never starts another call', async () => {
      const { turn } = await fixture.queued()
      let calls = 0
      const runner = createGenerationRunner({
        domain: fixture.domain,
        workerId: 'runner',
        leaseMs: 30000,
        prepare: async () => ({ kind: 'ok', value: await fixture.snapshot(turn) }),
        model: {
          async *stream() {
            calls++
            yield { kind: 'delta', text: 'answer' }
            yield {
              kind: 'finished',
              reason: 'complete',
              usage: { inputTokens: 12, outputTokens: 3 }
            }
          }
        }
      })
      const result = await Promise.all([
        runner({ identity, turnId: turn.id, signal: new AbortController().signal }),
        runner({ identity, turnId: turn.id, signal: new AbortController().signal })
      ])
      expect(result.filter((r) => r.kind === 'ok')).toHaveLength(1)
      expect(calls).toBe(1)
      const events = ok(await fixture.domain.readEvents({ identity, input: { turnId: turn.id } }))
      expect(events.terminal).toBe(true)
      const checkpoint = events.events.find((e) => e.event.kind === 'checkpoint')
      if (!checkpoint) throw new Error('Missing checkpoint')
      expect(
        ok(
          await fixture.domain.readEvents({
            identity,
            input: { turnId: turn.id, after: { turnId: turn.id, sequence: checkpoint.sequence } }
          })
        ).events.at(-1)?.event
      ).toMatchObject({ kind: 'state', state: { kind: 'completed' } })
      expect(calls).toBe(1)
    })
    it.each(['truncated', 'disconnected', 'error'] as const)(
      'never commits an assistant message after %s output',
      async (mode) => {
        const { turn } = await fixture.queued()
        const runner = createGenerationRunner({
          domain: fixture.domain,
          workerId: 'runner',
          leaseMs: 30000,
          prepare: async () => ({ kind: 'ok', value: await fixture.snapshot(turn) }),
          model: {
            async *stream(): AsyncGenerator<ModelStreamEvent> {
              yield { kind: 'delta', text: 'partial' }
              if (mode === 'truncated')
                yield {
                  kind: 'finished',
                  reason: 'length',
                  usage: { inputTokens: 10, outputTokens: 1 }
                }
              if (mode === 'error')
                yield {
                  kind: 'error',
                  error: { code: 'model-failed', message: 'Rejected', retryable: true }
                }
            }
          }
        })
        expect(
          await runner({ identity, turnId: turn.id, signal: new AbortController().signal })
        ).toMatchObject({ kind: 'error' })
        expect(
          ok(
            await fixture.projects.listMessages({
              identity,
              input: { conversationId: turn.conversationId, limit: 100 }
            })
          ).items
        ).toHaveLength(1)
        expect(
          ok(await fixture.domain.getTurn({ identity, input: { turnId: turn.id } })).attempt.state
            .kind
        ).toBe(mode === 'disconnected' ? 'interrupted' : 'failed')
      }
    )
    it('rejects a stopped model result even when the provider ignores cancellation', async () => {
      const { turn } = await fixture.queued()
      const runner = createGenerationRunner({
        domain: fixture.domain,
        workerId: 'runner',
        leaseMs: 30000,
        prepare: async () => ({ kind: 'ok', value: await fixture.snapshot(turn) }),
        model: {
          async *stream() {
            yield { kind: 'delta', text: 'before stop' }
            ok(
              await fixture.domain.cancelTurn({
                identity,
                input: {
                  turnId: turn.id,
                  expectedAttemptId: turn.attempt.id,
                  requestId: randomUUID()
                }
              })
            )
            yield { kind: 'delta', text: ' late' }
            yield {
              kind: 'finished',
              reason: 'complete',
              usage: { inputTokens: 10, outputTokens: 2 }
            }
          }
        }
      })
      expect(
        await runner({ identity, turnId: turn.id, signal: new AbortController().signal })
      ).toMatchObject({ kind: 'error' })
      expect(
        ok(await fixture.domain.getTurn({ identity, input: { turnId: turn.id } })).attempt.state
          .kind
      ).toBe('cancelled')
      expect(
        ok(
          await fixture.projects.listMessages({
            identity,
            input: { conversationId: turn.conversationId, limit: 100 }
          })
        ).items
      ).toHaveLength(1)
    })
    it('renews during preparation without holding a DB lock and persists preparation failure', async () => {
      const { turn } = await fixture.queued()
      const runner = createGenerationRunner({
        domain: fixture.domain,
        workerId: 'runner',
        leaseMs: 300,
        prepare: async () => {
          await delay(700)
          return {
            kind: 'error',
            error: { code: 'input-too-large', message: 'Budget exceeded', retryable: false }
          }
        },
        model: {
          async *stream() {
            throw new Error('Must not call provider')
            yield { kind: 'delta', text: '' }
          }
        }
      })
      const running = runner({ identity, turnId: turn.id, signal: new AbortController().signal })
      await delay(400)
      expect(ok(await fixture.domain.recoverExpired()).recovered).toBe(0)
      expect(await running).toMatchObject({ kind: 'error', error: { code: 'input-too-large' } })
      expect(
        ok(await fixture.domain.getTurn({ identity, input: { turnId: turn.id } })).attempt.state
          .kind
      ).toBe('failed')
    })
    it('rolls final message back when completion notification fails', async () => {
      const { turn } = await fixture.queued()
      const domain = createGenerationDomain({
        pool: fixture.database.applicationPool,
        hooks: {
          ...fixture.hooks,
          recordChange: async (input) => {
            const state = await input.client.query(
              'SELECT a.state FROM project_assistant.turns t JOIN project_assistant.generation_attempts a ON a.id=t.current_attempt_id WHERE t.id=$1',
              [turn.id]
            )
            if (state.rows[0]?.state.kind === 'completed') throw new Error('Commit failed')
            await fixture.hooks.recordChange?.(input)
          }
        }
      })
      const runner = createGenerationRunner({
        domain,
        workerId: 'runner',
        leaseMs: 30000,
        prepare: async () => ({ kind: 'ok', value: await fixture.snapshot(turn) }),
        model: {
          async *stream() {
            yield { kind: 'delta', text: 'answer' }
            yield {
              kind: 'finished',
              reason: 'complete',
              usage: { inputTokens: 1, outputTokens: 1 }
            }
          }
        }
      })
      expect(
        await runner({ identity, turnId: turn.id, signal: new AbortController().signal })
      ).toMatchObject({ kind: 'error' })
      expect(
        ok(
          await fixture.projects.listMessages({
            identity,
            input: { conversationId: turn.conversationId, limit: 100 }
          })
        ).items
      ).toHaveLength(1)
      expect(
        ok(await fixture.domain.getTurn({ identity, input: { turnId: turn.id } })).attempt.state
          .kind
      ).not.toBe('completed')
    })
  }
)
