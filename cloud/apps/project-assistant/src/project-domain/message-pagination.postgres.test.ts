import { randomUUID } from 'node:crypto'
import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import {
  createContextDatabase,
  contextIdentity as identity,
  otherContextIdentity as other,
  contextOk as ok
} from '../../test-support/project-context-database.js'
import { createGenerationDomain } from '../generation/generation-domain.js'
import type { OperationInput } from '@orca-cloud/project-assistant-contract'

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'message pagination compatibility on real PostgreSQL',
  () => {
    let database: Awaited<ReturnType<typeof createContextDatabase>>
    beforeAll(async () => {
      database = await createContextDatabase()
    })
    afterAll(async () => {
      await database?.close()
    })
    async function conversation(count: number) {
      const fixture = await database.turn()
      const generation = createGenerationDomain({ pool: database.applicationPool })
      ok(
        await generation.cancelTurn({
          identity,
          input: {
            turnId: fixture.turnId,
            expectedAttemptId: fixture.attemptId,
            requestId: randomUUID()
          }
        })
      )
      async function append() {
        const turn = ok(
          await generation.submitTurn({
            identity,
            input: {
              conversationId: fixture.conversation.id,
              requestId: randomUUID(),
              text: 'Message',
              mode: { kind: 'chat' }
            }
          })
        )
        ok(
          await generation.cancelTurn({
            identity,
            input: { turnId: turn.id, expectedAttemptId: turn.attempt.id, requestId: randomUUID() }
          })
        )
      }
      for (let n = 1; n < count; n++) await append()
      const read = (input: Omit<OperationInput<'listMessages'>, 'conversationId'> = {}) =>
        database.domain.listMessages({
          identity,
          input: { conversationId: fixture.conversation.id, ...input }
        })
      return { fixture, read, append }
    }
    it('reads the latest 100 in one page and pages backward without changing display order', async () => {
      const { read, append } = await conversation(105)
      const latest = ok(await read({ direction: 'latest', limit: 100 }))
      expect(latest.items.map((item) => item.sequence)).toEqual(
        Array.from({ length: 100 }, (_, index) => index + 6)
      )
      expect(latest.nextCursor).not.toBeNull()
      await append()
      const older = ok(
        await read({ direction: 'latest', limit: 100, cursor: latest.nextCursor ?? undefined })
      )
      expect(older.items.map((item) => item.sequence)).toEqual([1, 2, 3, 4, 5])
      expect(older.nextCursor).toBeNull()
      expect(
        ok(await read({ direction: 'latest', limit: 1 })).items.map((item) => item.sequence)
      ).toEqual([106])
      expect(new Set([...older.items, ...latest.items].map((item) => item.id)).size).toBe(105)
    })
    it('preserves old ascending cursors and bounds while rejecting direction mixing', async () => {
      const { read, append, fixture } = await conversation(5)
      const first = ok(await read({ limit: 2 }))
      expect(first.items.map((item) => item.sequence)).toEqual([1, 2])
      await append()
      const second = ok(await read({ limit: 2, cursor: first.nextCursor ?? undefined }))
      const third = ok(await read({ limit: 2, cursor: second.nextCursor ?? undefined }))
      expect(second.items.map((item) => item.sequence)).toEqual([3, 4])
      expect(third.items.map((item) => item.sequence)).toEqual([5])
      expect(third.nextCursor).toBeNull()
      expect(
        await read({ direction: 'latest', cursor: first.nextCursor ?? undefined })
      ).toMatchObject({ kind: 'error', error: { code: 'invalid-input' } })
      const latest = ok(await read({ direction: 'latest', limit: 2 }))
      expect(await read({ cursor: latest.nextCursor ?? undefined })).toMatchObject({
        kind: 'error',
        error: { code: 'invalid-input' }
      })
      expect(
        await database.domain.listMessages({
          identity: other,
          input: { conversationId: fixture.conversation.id, direction: 'latest' }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      const foreign = await conversation(2)
      expect(
        await foreign.read({ direction: 'latest', cursor: latest.nextCursor ?? undefined })
      ).toMatchObject({ kind: 'error', error: { code: 'invalid-input' } })
    })
    it('returns no next cursor for a single latest page', async () => {
      const { read } = await conversation(1)
      const page = ok(await read({ direction: 'latest', limit: 1 }))
      expect(page.items.map((item) => item.sequence)).toEqual([1])
      expect(page.nextCursor).toBeNull()
    })
  }
)
