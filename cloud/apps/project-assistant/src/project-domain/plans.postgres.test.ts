import { fingerprintModelInput } from '../project-context/snapshot-input.js'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  type TurnMode,
  type PlanVersion,
  MessageSchema,
  SnapshotSchema
} from '@orca-cloud/project-assistant-contract'
import {
  createContextDatabase,
  contextIdentity as identity,
  otherContextIdentity as other,
  contextOk as ok
} from '../../test-support/project-context-database.js'
import { createGenerationDomain } from '../generation/generation-domain.js'
import { persistContextSnapshot } from '../project-context/context-snapshot-store.js'
import { createPlanDomain } from './plans.js'
import { createPlanGenerationHooks } from './plan-generation.js'
import { createGenerationRunner } from '../generation/generation-runner.js'
const usage = { inputTokens: 20, outputTokens: 30 }
describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'P09 real PostgreSQL plans',
  () => {
    let db: Awaited<ReturnType<typeof createContextDatabase>>
    beforeAll(async () => {
      db = await createContextDatabase()
      const sql = readFileSync(
        new URL('../postgres/sql/006-project-plans.sql', import.meta.url),
        'utf8'
      )
      if (
        !(await db.pool.query("SELECT to_regclass('project_assistant.plans') AS table_name"))
          .rows[0].table_name
      )
        await db.pool.query(sql)
      await db.grantRuntime()
    })
    afterAll(async () => {
      await db?.close()
    })
    function generation(failNotification = false) {
      return createGenerationDomain({
        pool: db.applicationPool,
        hooks: {
          ...createPlanGenerationHooks({
            recordChange: async () => {
              if (failNotification) throw new Error('injected')
            }
          }),
          persistSnapshot: async ({ client, claim, snapshot }) => {
            await persistContextSnapshot({ client, identity: claim.identity, snapshot })
          }
        }
      })
    }
    async function prepare(
      mode: TurnMode = { kind: 'new-plan', title: 'Implementation' },
      prior?: PlanVersion,
      existing?: Awaited<ReturnType<typeof db.turn>>
    ) {
      let fixture = existing ?? (await db.turn())
      const domain = generation()
      if (existing) {
        const turn = ok(
          await domain.submitTurn({
            identity,
            input: {
              conversationId: fixture.conversation.id,
              requestId: randomUUID(),
              text: 'Revise this plan',
              mode
            }
          })
        )
        const messages = ok(
          await db.domain.listMessages({
            identity,
            input: { conversationId: fixture.conversation.id }
          })
        ).items
        const message = MessageSchema.parse(
          messages.find((message) => message.id === turn.messageId)
        )
        fixture = { ...fixture, turnId: turn.id, attemptId: turn.attempt.id, message }
      } else
        await db.pool.query('UPDATE project_assistant.turns SET mode=$2 WHERE id=$1', [
          fixture.turnId,
          JSON.stringify(mode)
        ])
      const snapshot = await db.snapshot(fixture)
      if (prior)
        snapshot.plan = { planId: prior.planId, version: prior.version, markdown: prior.markdown }
      const claim = ok(
        await domain.claim({ identity, turnId: fixture.turnId, workerId: 'p09', leaseMs: 300000 })
      )
      ok(await domain.commit({ claim, change: { kind: 'snapshot', snapshot } }))
      ok(
        await domain.commit({
          claim,
          change: {
            kind: 'checkpoint',
            event: {
              kind: 'checkpoint',
              text: 'Complete plan',
              state: { kind: 'streaming', snapshotId: snapshot.id, checkpoint: 0 }
            }
          }
        })
      )
      return { fixture, domain, claim, snapshot }
    }
    async function complete(item: Awaited<ReturnType<typeof prepare>>, domain = item.domain) {
      return domain.commit({
        claim: item.claim,
        change: { kind: 'complete', text: 'Complete plan', usage, plan: null }
      })
    }
    async function first(item: Awaited<ReturnType<typeof prepare>>) {
      const plans = createPlanDomain({ pool: db.applicationPool })
      const plan = ok(
        await plans.listPlans({ identity, input: { projectId: item.fixture.project.id } })
      ).items[0]
      if (!plan) throw new Error('No plan')
      return ok(await plans.getPlanVersion({ identity, input: { planId: plan.id, version: 1 } }))
    }
    it('atomically creates v1 and v2 while preserving history and authorizing reads', async () => {
      const item = await prepare()
      ok(await complete(item))
      const v1 = await first(item)
      const revision = await prepare(
        { kind: 'revise-plan', planId: v1.planId, expectedPlanVersion: 1 },
        v1,
        item.fixture
      )
      ok(await complete(revision))
      const plans = createPlanDomain({ pool: db.applicationPool })
      expect(
        ok(await plans.getPlanVersion({ identity, input: { planId: v1.planId, version: 1 } }))
      ).toEqual(v1)
      expect(
        ok(await plans.listPlanVersions({ identity, input: { planId: v1.planId, limit: 1 } }))
          .nextCursor
      ).not.toBeNull()
      expect(
        (await plans.getPlanVersion({ identity: other, input: { planId: v1.planId, version: 1 } }))
          .kind
      ).toBe('error')
      await expect(
        db.pool.query(
          'UPDATE project_assistant.plan_versions SET payload=payload WHERE plan_id=$1',
          [v1.planId]
        )
      ).rejects.toThrow('immutable')
    })
    it('keeps private room plans out of a project member’s list and prevents member archiving', async () => {
      const item = await prepare()
      ok(await complete(item))
      const version = await first(item)
      const { project } = item.fixture
      await db.pool.query(
        "INSERT INTO project_assistant.project_members(project_id,subject,role) VALUES($1,$2,'member')",
        [project.id, other.subject]
      )
      const plans = createPlanDomain({ pool: db.applicationPool })
      expect(
        ok(await plans.listPlans({ identity: other, input: { projectId: project.id } })).items
      ).toEqual([])
      expect(
        await plans.getPlanVersion({
          identity: other,
          input: { planId: version.planId, version: 1 }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      expect(
        await db.domain.updateProject({
          identity: other,
          input: {
            projectId: project.id,
            requestId: randomUUID(),
            expectedRevision: project.revision,
            change: { kind: 'archive' }
          }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    })
    it('keeps the losing revision as a checkpoint without overwriting the winning version', async () => {
      const initial = await prepare()
      ok(await complete(initial))
      const v1 = await first(initial)
      const mode: TurnMode = { kind: 'revise-plan', planId: v1.planId, expectedPlanVersion: 1 }
      const a = await prepare(mode, v1, initial.fixture)
      const conversation = ok(
        await db.domain.createConversation({
          identity,
          input: {
            projectId: initial.fixture.project.id,
            requestId: randomUUID(),
            title: 'Other window'
          }
        })
      )
      const b = await prepare(mode, v1, { ...initial.fixture, conversation })
      ok(await complete(a))
      expect(await complete(b)).toMatchObject({
        kind: 'error',
        error: { code: 'version-conflict', currentVersion: 2 }
      })
      const draft = ok(await b.domain.getTurn({ identity, input: { turnId: b.claim.turnId } }))
      expect(draft.attempt.state.kind).toBe('streaming')
      const events = ok(await b.domain.readEvents({ identity, input: { turnId: b.claim.turnId } }))
      expect(JSON.stringify(events)).toContain('Complete plan')
      expect(
        ok(
          await createPlanDomain({ pool: db.applicationPool }).listPlanVersions({
            identity,
            input: { planId: v1.planId }
          })
        ).items
      ).toHaveLength(2)
    })
    it('adopts only an explicit plan-source patch and checks project, version and actor', async () => {
      const item = await prepare()
      ok(await complete(item))
      const plan = await first(item)
      const projectId = item.fixture.project.id
      expect(
        ok(await db.contextDomain.getContext({ identity, input: { projectId } })).entries
      ).toEqual([])
      const patch = [
        {
          kind: 'add' as const,
          category: 'decision' as const,
          text: 'Use the selected recommendation',
          source: {
            kind: 'plan' as const,
            planId: plan.planId,
            version: 1,
            section: 'Architecture'
          }
        }
      ]
      const input = { projectId, expectedVersion: 0, requestId: randomUUID(), patch }
      expect(await db.contextDomain.patchContext({ identity: other, input })).toMatchObject({
        kind: 'error',
        error: { code: 'not-found' }
      })
      const foreign = await db.project()
      expect(
        await db.contextDomain.patchContext({
          identity,
          input: { ...input, projectId: foreign.id }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      expect(
        await db.contextDomain.patchContext({
          identity,
          input: {
            ...input,
            patch: [
              {
                kind: 'add',
                category: 'decision',
                text: 'Use recommendation',
                source: { kind: 'plan', planId: plan.planId, version: 999, section: 'Architecture' }
              }
            ]
          }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      const adopted = ok(await db.contextDomain.patchContext({ identity, input }))
      expect(adopted.entries).toHaveLength(1)
      expect(adopted.entries[0]?.source).toEqual(patch[0]?.source)
      expect(ok(await db.contextDomain.patchContext({ identity, input }))).toEqual(adopted)
      expect(
        await db.contextDomain.patchContext({
          identity,
          input: { ...input, requestId: randomUUID() }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'version-conflict' } })
      expect(
        (
          await db.pool.query(
            'SELECT project_id FROM project_assistant.tencent_proxy_workspaces WHERE project_id=$1',
            [projectId]
          )
        ).rows
      ).toHaveLength(0)
      expect(
        ok(
          await createPlanDomain({ pool: db.applicationPool }).getPlanVersion({
            identity,
            input: { planId: plan.planId, version: 1 }
          })
        )
      ).toEqual(plan)
    })
    it('rejects a revision whose selected snapshot document was changed', async () => {
      const initial = await prepare()
      ok(await complete(initial))
      const v1 = await first(initial)
      const revision = await prepare(
        { kind: 'revise-plan', planId: v1.planId, expectedPlanVersion: 1 },
        { ...v1, markdown: 'Forged document' },
        initial.fixture
      )
      expect(await complete(revision)).toMatchObject({
        kind: 'error',
        error: { code: 'invalid-input' }
      })
      expect(
        ok(
          await createPlanDomain({ pool: db.applicationPool }).listPlanVersions({
            identity,
            input: { planId: v1.planId }
          })
        ).items
      ).toHaveLength(1)
    })
    it('rolls back plan and assistant message when notification transaction fails', async () => {
      const item = await prepare()
      expect((await complete(item, generation(true))).kind).toBe('error')
      expect(
        ok(
          await createPlanDomain({ pool: db.applicationPool }).listPlans({
            identity,
            input: { projectId: item.fixture.project.id }
          })
        ).items
      ).toEqual([])
      expect(
        ok(
          await db.domain.listMessages({
            identity,
            input: { conversationId: item.fixture.conversation.id }
          })
        ).items
      ).toHaveLength(1)
    })
    it.each(['new-plan', 'revise-plan'] as const)(
      'rejects a %s completed after its background changed',
      async (kind) => {
        const initial = await prepare()
        let prior: PlanVersion | null = null
        if (kind === 'revise-plan') {
          ok(await complete(initial))
          prior = await first(initial)
        }
        const item = prior
          ? await prepare(
              { kind: 'revise-plan', planId: prior.planId, expectedPlanVersion: 1 },
              prior,
              initial.fixture
            )
          : initial
        const messagesBefore = ok(
          await db.domain.listMessages({
            identity,
            input: { conversationId: item.fixture.conversation.id }
          })
        )
        ok(
          await db.contextDomain.patchContext({
            identity,
            input: {
              projectId: item.fixture.project.id,
              expectedVersion: 0,
              requestId: randomUUID(),
              patch: [
                {
                  kind: 'add',
                  category: 'constraint',
                  text: 'New background',
                  source: { kind: 'manual' }
                }
              ]
            }
          })
        )
        expect(await complete(item)).toMatchObject({
          kind: 'error',
          error: { code: 'version-conflict', currentVersion: 1 }
        })
        const plans = createPlanDomain({ pool: db.applicationPool })
        if (prior) {
          expect(
            ok(await plans.listPlanVersions({ identity, input: { planId: prior.planId } })).items
          ).toEqual([prior])
        } else {
          expect(
            ok(await plans.listPlans({ identity, input: { projectId: item.fixture.project.id } }))
              .items
          ).toEqual([])
        }
        expect(
          ok(
            await db.domain.listMessages({
              identity,
              input: { conversationId: item.fixture.conversation.id }
            })
          )
        ).toEqual(messagesBefore)
        expect(
          ok(
            await db.contextDomain.getContext({
              identity,
              input: { projectId: item.fixture.project.id }
            })
          ).entries
        ).toHaveLength(1)
      }
    )
    it('rejects stopped claims without publishing a plan', async () => {
      const item = await prepare()
      ok(
        await item.domain.cancelTurn({
          identity,
          input: {
            turnId: item.claim.turnId,
            expectedAttemptId: item.claim.attemptId,
            requestId: randomUUID()
          }
        })
      )
      expect((await complete(item)).kind).toBe('error')
      expect(
        ok(
          await createPlanDomain({ pool: db.applicationPool }).listPlans({
            identity,
            input: { projectId: item.fixture.project.id }
          })
        ).items
      ).toEqual([])
    })
    it('fails closed when plan capabilities are missing', async () => {
      const fixture = await db.turn()
      const domain = createGenerationDomain({ pool: db.applicationPool })
      expect(
        await domain.submitTurn({
          identity,
          input: {
            conversationId: fixture.conversation.id,
            requestId: randomUUID(),
            text: 'Plan',
            mode: { kind: 'new-plan', title: 'Plan' }
          }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'unsupported-capability' } })
    })
    it.each(['complete', 'length'] as const)(
      'runner publishes only complete model output: %s',
      async (reason) => {
        const fixture = await db.turn()
        await db.pool.query('UPDATE project_assistant.turns SET mode=$2 WHERE id=$1', [
          fixture.turnId,
          JSON.stringify({ kind: 'new-plan', title: 'Plan' })
        ])
        const run = createGenerationRunner({
          domain: generation(),
          workerId: 'runner',
          leaseMs: 300000,
          prepare: async () => ({ kind: 'ok', value: await db.snapshot(fixture) }),
          model: {
            countTokens: async () => ({
              kind: 'ok',
              value: { tokens: 30, counterVersion: 'fixture' }
            }),
            async *stream({ snapshot }) {
              expect(snapshot.input.system).toContain('complete Markdown project plan')
              expect(snapshot.budget.countedInputTokens).toBe(30)
              const stored = SnapshotSchema.parse(
                (
                  await db.pool.query(
                    'SELECT payload FROM project_assistant.context_snapshots WHERE id=$1',
                    [snapshot.id]
                  )
                ).rows[0].payload
              )
              expect(stored).toEqual(snapshot)
              expect(stored.inputFingerprint).toBe(fingerprintModelInput(snapshot.input))
              yield { kind: 'delta', text: 'Partial' }
              yield { kind: 'finished', reason, usage }
            }
          }
        })
        expect(
          (await run({ identity, turnId: fixture.turnId, signal: new AbortController().signal }))
            .kind
        ).toBe(reason === 'complete' ? 'ok' : 'error')
        expect(
          ok(
            await createPlanDomain({ pool: db.applicationPool }).listPlans({
              identity,
              input: { projectId: fixture.project.id }
            })
          ).items
        ).toHaveLength(reason === 'complete' ? 1 : 0)
      }
    )
  }
)
