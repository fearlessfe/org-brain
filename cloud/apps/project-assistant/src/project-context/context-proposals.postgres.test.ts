import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { generationFixture, identity, ok } from '../../test-support/generation-database.js'
import { createGenerationDomain } from '../generation/generation-domain.js'
import type { GenerationCommit } from '../ports/generation.js'

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'P08 proposal commit fencing',
  () => {
    let fixture: Awaited<ReturnType<typeof generationFixture>>
    beforeAll(async () => {
      fixture = await generationFixture()
    })
    afterAll(async () => {
      await fixture?.close()
    })
    async function claim() {
      const { project, turn } = await fixture.queued()
      const claim = ok(
        await fixture.domain.claim({ identity, turnId: turn.id, workerId: 'p08', leaseMs: 30000 })
      )
      const change: Extract<GenerationCommit, { kind: 'proposal' }> = {
        kind: 'proposal',
        expectedVersion: 0,
        messageId: turn.messageId,
        patch: [
          {
            kind: 'add',
            category: 'constraint',
            text: 'Tentative scope',
            source: { kind: 'message', messageId: turn.messageId }
          }
        ]
      }
      return { project, turn, claim, change }
    }
    it.each(['stopped', 'expired', 'replaced', 'revoked'] as const)(
      'rejects a late proposal for a %s claim',
      async (reason) => {
        const source = await claim()
        if (reason === 'stopped')
          ok(
            await fixture.domain.cancelTurn({
              identity,
              input: {
                turnId: source.turn.id,
                expectedAttemptId: source.turn.attempt.id,
                requestId: randomUUID()
              }
            })
          )
        if (reason === 'expired')
          await fixture.database.pool.query(
            "UPDATE project_assistant.generation_attempts SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
            [source.claim.attemptId]
          )
        if (reason === 'replaced')
          await fixture.database.pool.query(
            'UPDATE project_assistant.generation_attempts SET generation=generation+1 WHERE id=$1',
            [source.claim.attemptId]
          )
        if (reason === 'revoked')
          await fixture.database.pool.query(
            "UPDATE project_assistant.project_members SET status='revoked' WHERE project_id=$1",
            [source.project.id]
          )
        expect(await fixture.domain.commit(source)).toMatchObject({ kind: 'error' })
        expect(
          (
            await fixture.database.pool.query(
              'SELECT * FROM project_assistant.context_proposals WHERE turn_id=$1',
              [source.turn.id]
            )
          ).rows
        ).toEqual([])
        expect(
          (
            await fixture.database.pool.query(
              'SELECT * FROM project_assistant.generation_effects WHERE turn_id=$1',
              [source.turn.id]
            )
          ).rows
        ).toEqual([])
      }
    )
    it('commits one proposal and stable event sequence on duplicate writes', async () => {
      const source = await claim()
      const first = ok(await fixture.domain.commit(source))
      expect(ok(await fixture.domain.commit(source))).toEqual(first)
      expect(
        (
          await fixture.database.pool.query(
            'SELECT * FROM project_assistant.context_proposals WHERE turn_id=$1',
            [source.turn.id]
          )
        ).rows
      ).toHaveLength(1)
      expect(
        await fixture.domain.commit({
          ...source,
          change: {
            ...source.change,
            patch: [
              {
                kind: 'add',
                category: 'goal',
                text: 'Other',
                source: { kind: 'message', messageId: source.turn.messageId }
              }
            ]
          }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'idempotency-conflict' } })
    })
    it('rolls back the proposal and effect when its transactional event fails', async () => {
      const source = await claim()
      const domain = createGenerationDomain({
        pool: fixture.database.applicationPool,
        hooks: {
          ...fixture.hooks,
          recordChange: async () => {
            throw new Error('Notification transaction rejected')
          }
        }
      })
      expect(await domain.commit(source)).toMatchObject({ kind: 'error' })
      expect(
        (
          await fixture.database.pool.query(
            'SELECT * FROM project_assistant.context_proposals WHERE turn_id=$1',
            [source.turn.id]
          )
        ).rows
      ).toEqual([])
      expect(
        (
          await fixture.database.pool.query(
            'SELECT * FROM project_assistant.generation_effects WHERE turn_id=$1',
            [source.turn.id]
          )
        ).rows
      ).toEqual([])
    })
    it.each(['stopped', 'expired'] as const)(
      'rejects a none completion for a %s claim',
      async (reason) => {
        const source = await claim()
        if (reason === 'stopped')
          ok(
            await fixture.domain.cancelTurn({
              identity,
              input: {
                turnId: source.turn.id,
                expectedAttemptId: source.turn.attempt.id,
                requestId: randomUUID()
              }
            })
          )
        else
          await fixture.database.pool.query(
            "UPDATE project_assistant.generation_attempts SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
            [source.claim.attemptId]
          )
        expect(
          await fixture.domain.commit({
            claim: source.claim,
            change: { kind: 'extraction-complete', expectedVersion: 0 }
          })
        ).toMatchObject({ kind: 'error' })
        expect(
          (
            await fixture.database.pool.query(
              'SELECT * FROM project_assistant.generation_effects WHERE turn_id=$1',
              [source.turn.id]
            )
          ).rows
        ).toEqual([])
      }
    )
    it('commits none completion once without a context save receipt', async () => {
      const source = await claim()
      const command = {
        claim: source.claim,
        change: { kind: 'extraction-complete' as const, expectedVersion: 0 }
      }
      const first = ok(await fixture.domain.commit(command))
      expect(ok(await fixture.domain.commit(command))).toEqual(first)
      expect(
        (
          await fixture.database.pool.query(
            'SELECT * FROM project_assistant.generation_effects WHERE turn_id=$1',
            [source.turn.id]
          )
        ).rows
      ).toHaveLength(1)
      expect(
        (
          await fixture.database.pool.query(
            "SELECT event FROM project_assistant.turn_events WHERE turn_id=$1 AND event->>'kind'='context-saved'",
            [source.turn.id]
          )
        ).rows
      ).toEqual([])
    })
  }
)
