import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createContextDatabase,
  contextIdentity as identity,
  contextOk as ok
} from '../../test-support/project-context-database.js'
import { persistContextSnapshot } from '../project-context/context-snapshot-store.js'
import { createGenerationDomain } from './generation-domain.js'
import { createGenerationRunner } from './generation-runner.js'

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'generation context changes',
  () => {
    let db: Awaited<ReturnType<typeof createContextDatabase>>
    beforeAll(async () => {
      db = await createContextDatabase()
    })
    afterAll(async () => {
      await db?.close()
    })

    it('rejects an answer when context changes during streaming and preserves only its checkpoint', async () => {
      const fixture = await db.turn()
      const projectId = fixture.project.id
      const patch = (expectedVersion: number) =>
        db.contextDomain.patchContext({
          identity,
          input: {
            projectId,
            expectedVersion,
            requestId: randomUUID(),
            patch: [
              {
                kind: 'add',
                category: 'constraint',
                text: `Background ${expectedVersion + 1}`,
                source: { kind: 'manual' }
              }
            ]
          }
        })
      ok(await patch(0))
      const domain = createGenerationDomain({
        pool: db.applicationPool,
        hooks: {
          persistSnapshot: async ({ client, claim, snapshot }) => {
            await persistContextSnapshot({ client, identity: claim.identity, snapshot })
          }
        }
      })
      const runner = createGenerationRunner({
        domain,
        workerId: 'context-regression',
        leaseMs: 30000,
        prepare: async () => ({ kind: 'ok', value: await db.snapshot(fixture) }),
        model: {
          async *stream({ snapshot }) {
            expect(snapshot.context.version).toBe(1)
            yield { kind: 'delta', text: 'Answer based on v1' }
            const current = ok(
              await domain.getTurn({ identity, input: { turnId: fixture.turnId } })
            )
            expect(current.attempt.state.kind).toBe('streaming')
            ok(await patch(1))
            yield {
              kind: 'finished',
              reason: 'complete',
              usage: { inputTokens: 10, outputTokens: 5 }
            }
          }
        }
      })
      expect(
        await runner({ identity, turnId: fixture.turnId, signal: new AbortController().signal })
      ).toMatchObject({
        kind: 'error',
        error: { code: 'version-conflict', currentVersion: 2 }
      })
      const turn = ok(await domain.getTurn({ identity, input: { turnId: fixture.turnId } }))
      expect(turn.attempt.state).toMatchObject({
        kind: 'failed',
        error: { code: 'version-conflict' }
      })
      expect(
        ok(
          await db.domain.listMessages({
            identity,
            input: { conversationId: fixture.conversation.id }
          })
        ).items
      ).toEqual([fixture.message])
      const events = ok(await domain.readEvents({ identity, input: { turnId: fixture.turnId } }))
      expect(events.terminal).toBe(true)
      expect(events.events).toContainEqual(
        expect.objectContaining({
          event: expect.objectContaining({ kind: 'checkpoint', text: 'Answer based on v1' })
        })
      )
    })
  }
)
