import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createContextDatabase,
  contextIdentity as identity,
  contextOk as ok
} from '../../test-support/project-context-database.js'
import { persistContextSnapshot } from '../project-context/context-snapshot-store.js'
import { createPlanGenerationHooks } from '../project-domain/plan-generation.js'
import { createGenerationDomain } from './generation-domain.js'
import { createGenerationRunner } from './generation-runner.js'

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'generation preparation failure finalization',
  () => {
    let database: Awaited<ReturnType<typeof createContextDatabase>>
    beforeAll(async () => {
      database = await createContextDatabase()
    })
    afterAll(async () => {
      await database?.close()
    })
    it.each(['context-change', 'replacement-attempt'] as const)(
      'finalizes only the original active claim: %s',
      async (race) => {
        const fixture = await database.turn()
        await database.pool.query('UPDATE project_assistant.turns SET mode=$2 WHERE id=$1', [
          fixture.turnId,
          JSON.stringify({ kind: 'new-plan', title: 'Implementation' })
        ])
        const domain = createGenerationDomain({
          pool: database.applicationPool,
          hooks: {
            ...createPlanGenerationHooks(),
            persistSnapshot: async ({ client, claim, snapshot }) => {
              await persistContextSnapshot({ client, identity: claim.identity, snapshot })
            }
          }
        })
        let streamed = false
        const run = createGenerationRunner({
          domain,
          workerId: 'preparation-race',
          leaseMs: 300000,
          prepare: async () => ({ kind: 'ok', value: await database.snapshot(fixture) }),
          model: {
            async countTokens() {
              if (race === 'context-change') {
                ok(
                  await database.contextDomain.patchContext({
                    identity,
                    input: {
                      projectId: fixture.project.id,
                      expectedVersion: 0,
                      requestId: randomUUID(),
                      patch: [
                        {
                          kind: 'add',
                          category: 'constraint',
                          text: 'Changed during counting',
                          source: { kind: 'manual' }
                        }
                      ]
                    }
                  })
                )
              } else {
                ok(
                  await domain.cancelTurn({
                    identity,
                    input: {
                      turnId: fixture.turnId,
                      expectedAttemptId: fixture.attemptId,
                      requestId: randomUUID()
                    }
                  })
                )
                ok(
                  await domain.retryTurn({
                    identity,
                    input: {
                      turnId: fixture.turnId,
                      expectedAttemptId: fixture.attemptId,
                      requestId: randomUUID()
                    }
                  })
                )
              }
              return { kind: 'ok', value: { tokens: 30, counterVersion: 'fixture' } }
            },
            async *stream() {
              streamed = true
              yield { kind: 'delta', text: 'Must never stream' }
            }
          }
        })
        const result = await run({
          identity,
          turnId: fixture.turnId,
          signal: new AbortController().signal
        })
        expect(result).toMatchObject({
          kind: 'error',
          error: { code: race === 'context-change' ? 'version-conflict' : 'attempt-conflict' }
        })
        expect(streamed).toBe(false)
        expect(
          (
            await database.pool.query(
              'SELECT id FROM project_assistant.context_snapshots WHERE attempt_id=$1',
              [fixture.attemptId]
            )
          ).rows
        ).toEqual([])
        const turn = ok(await domain.getTurn({ identity, input: { turnId: fixture.turnId } }))
        if (race === 'context-change') {
          expect(turn.attempt.state).toMatchObject({
            kind: 'failed',
            error: { code: 'version-conflict', currentVersion: 1 }
          })
          const events = ok(
            await domain.readEvents({ identity, input: { turnId: fixture.turnId } })
          )
          expect(JSON.stringify(events)).toContain('version-conflict')
          const retry = ok(
            await domain.retryTurn({
              identity,
              input: {
                turnId: fixture.turnId,
                expectedAttemptId: fixture.attemptId,
                requestId: randomUUID()
              }
            })
          )
          expect(retry.attempt.state.kind).toBe('queued')
        } else {
          expect(turn.attempt.id).not.toBe(fixture.attemptId)
          expect(turn.attempt.state.kind).toBe('queued')
          const old = (
            await database.pool.query(
              'SELECT state FROM project_assistant.generation_attempts WHERE id=$1',
              [fixture.attemptId]
            )
          ).rows[0]
          expect(old.state.kind).toBe('cancelled')
        }
      }
    )
  }
)
