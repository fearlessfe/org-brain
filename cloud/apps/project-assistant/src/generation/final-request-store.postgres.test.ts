import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import {
  createContextDatabase,
  contextIdentity as identity,
  contextOk as ok
} from '../../test-support/project-context-database.js'
import { createGenerationDomain } from './generation-domain.js'
import { persistContextSnapshot } from '../project-context/context-snapshot-store.js'
import { persistFinalRequest } from './final-request-store.js'

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'durable final request authorization',
  () => {
    let database: Awaited<ReturnType<typeof createContextDatabase>>
    beforeAll(async () => {
      database = await createContextDatabase()
    })
    afterAll(async () => {
      await database?.close()
    })
    async function streaming() {
      const source = await database.turn()
      const domain = createGenerationDomain({
        pool: database.applicationPool,
        hooks: {
          persistSnapshot: ({ client, claim, snapshot }) =>
            persistContextSnapshot({ client, identity: claim.identity, snapshot }).then(() => {})
        }
      })
      const claim = ok(
        await domain.claim({
          identity,
          turnId: source.turnId,
          workerId: 'final-gate',
          leaseMs: 30000
        })
      )
      const snapshot = await database.snapshot(source)
      ok(await domain.commit({ claim, change: { kind: 'snapshot', snapshot } }))
      return { source, domain, claim, snapshot }
    }
    const receipt = {
      body: '{ "model": "glm-5.3", "messages": [] }',
      inputTokens: 20,
      outputTokens: 100
    }
    it('stores exact bytes for every attempt and prevents mutation', async () => {
      const f = await streaming()
      for (let i = 0; i < 2; i++)
        await persistFinalRequest({ pool: database.applicationPool, ...f, receipt })
      const rows = await database.applicationPool.query(
        'SELECT request_body FROM project_assistant.final_model_requests WHERE attempt_id=$1',
        [f.claim.attemptId]
      )
      expect(rows.rows).toEqual([{ request_body: receipt.body }, { request_body: receipt.body }])
      await expect(
        database.pool.query(
          "UPDATE project_assistant.final_model_requests SET request_body='{}' WHERE attempt_id=$1",
          [f.claim.attemptId]
        )
      ).rejects.toThrow('immutable')
    })
    it.each(['cancel', 'version', 'membership', 'withdrawal', 'stale-claim'] as const)(
      'rejects %s before recording approval',
      async (kind) => {
        const f = await streaming()
        if (kind === 'cancel')
          ok(
            await f.domain.cancelTurn({
              identity,
              input: {
                turnId: f.claim.turnId,
                expectedAttemptId: f.claim.attemptId,
                requestId: randomUUID()
              }
            })
          )
        if (kind === 'version')
          ok(
            await database.contextDomain.patchContext({
              identity,
              input: {
                projectId: f.claim.projectId,
                expectedVersion: 0,
                requestId: randomUUID(),
                patch: [
                  { kind: 'add', category: 'goal', text: 'updated', source: { kind: 'manual' } }
                ]
              }
            })
          )
        if (kind === 'membership')
          await database.pool.query(
            "UPDATE project_assistant.project_members SET status='revoked' WHERE project_id=$1 AND subject=$2",
            [f.claim.projectId, identity.subject]
          )
        if (kind === 'withdrawal')
          await database.pool.query(
            'INSERT INTO project_assistant.withdrawn_messages(message_id) VALUES($1)',
            [f.snapshot.currentMessage.id]
          )
        const claim =
          kind === 'stale-claim' ? { ...f.claim, generation: f.claim.generation + 1 } : f.claim
        await expect(
          persistFinalRequest({ pool: database.applicationPool, ...f, claim, receipt })
        ).rejects.toThrow()
        expect(
          (
            await database.pool.query(
              'SELECT id FROM project_assistant.final_model_requests WHERE attempt_id=$1',
              [f.claim.attemptId]
            )
          ).rows
        ).toEqual([])
      }
    )
  }
)
