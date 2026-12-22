import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  OperationSchemas as ops,
  SubjectSchema,
  type ContributionAction,
  type WorkAction
} from '@orca-cloud/project-assistant-contract'
import {
  createContextDatabase,
  contextIdentity as identity,
  contextOk as ok
} from '../../test-support/project-context-database.js'
import { createContributionDomain } from './contribution-review.js'
import { createOfficialMemoryControl } from '../official-memory/control.js'
import { createBackendHttpFixture, fixtureToken } from '../../test-support/backend-http-fixture.js'

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'room team, delivery and contribution review',
  () => {
    it('releases the project lock during an email invite, rechecks authorization and replays without directory access', async () => {
      const db = await createContextDatabase()
      try {
        const { project, conversation } = await db.turn()
        const invitee = SubjectSchema.parse(randomUUID())
        let queries = 0
        const domain = createContributionDomain(db.applicationPool, {
          async findByEmail(email) {
            queries++
            await db.pool.query(
              'SELECT id FROM project_assistant.projects WHERE id=$1 FOR UPDATE NOWAIT',
              [project.id]
            )
            if (email === 'archived@example.test')
              await db.pool.query(
                "UPDATE project_assistant.projects SET status='archived' WHERE id=$1",
                [project.id]
              )
            return invitee
          }
        })
        const input = ops.shareProjectRoom.input.parse({
          projectId: project.id,
          conversationId: conversation.id,
          requestId: randomUUID(),
          email: 'active@example.test'
        })
        const other = { ...identity, subject: invitee }
        expect(await domain.shareProjectRoom({ identity: other, input })).toMatchObject({
          kind: 'error',
          error: { code: 'not-found' }
        })
        expect(queries).toBe(0)
        expect(ok(await domain.shareProjectRoom({ identity, input }))).toEqual({ ok: true })
        expect(ok(await domain.shareProjectRoom({ identity, input }))).toEqual({ ok: true })
        expect(queries).toBe(1)
        expect(
          await domain.shareProjectRoom({
            identity,
            input: ops.shareProjectRoom.input.parse({ ...input, email: 'changed@example.test' })
          })
        ).toMatchObject({ kind: 'error', error: { code: 'idempotency-conflict' } })
        const memory = createOfficialMemoryControl({ pool: db.applicationPool })
        const hidden = ok(
          await db.domain.createConversation({
            identity,
            input: { projectId: project.id, requestId: randomUUID(), title: 'Private' }
          })
        )
        const status = ok(await memory.status({ identity: other, projectId: project.id }))
        expect(status.scopes.map((room) => room.conversationId)).toContain(conversation.id)
        expect(status.scopes.map((room) => room.conversationId)).not.toContain(hidden.id)
        expect(queries).toBe(1)
        expect(
          await domain.shareProjectRoom({
            identity,
            input: ops.shareProjectRoom.input.parse({
              ...input,
              requestId: randomUUID(),
              email: 'archived@example.test'
            })
          })
        ).toMatchObject({ kind: 'error', error: { code: 'project-archived' } })
        expect(queries).toBe(2)
      } finally {
        await db.close()
      }
    })
    it('shares a room before planning, separates delivery from acceptance, revises an appealed score, and filters every view after withdrawal', async () => {
      const f = await createBackendHttpFixture({
        contributionSuggestions: [
          { index: 0, dimension: 'decision', grade: 'exceeds', quote: 'Invented approval' },
          { index: 1, dimension: 'decision', grade: 'insufficient', quote: 'Check code expiry' },
          { index: 0, dimension: 'inspection', grade: 'meets', quote: 'Verified' },
          { index: 1, dimension: 'delivery', grade: 'insufficient', quote: 'Expiry test passes' }
        ]
      })
      try {
        const contributor = SubjectSchema.parse(randomUUID()),
          reviewer = SubjectSchema.parse(randomUUID()),
          spectator = SubjectSchema.parse(randomUUID())
        const authorToken = await fixtureToken(f.secret, contributor),
          reviewerToken = await fixtureToken(f.secret, reviewer),
          spectatorToken = await fixtureToken(f.secret, spectator)
        const project = ops.createProject.output.parse(
          (await f.call('createProject', { name: 'Contributions', requestId: randomUUID() })).body
        )
        const projectId = project.id
        const room = ops.createConversation.output.parse(
          (
            await f.call('createConversation', {
              projectId,
              title: 'Approval',
              requestId: randomUUID()
            })
          ).body
        )
        const share = (subject: string, token = f.token) =>
          f.call(
            'shareProjectRoom',
            { projectId, conversationId: room.id, subject, requestId: randomUUID() },
            token
          )
        expect((await share(contributor)).status).toBe(200)
        expect((await share(reviewer, authorToken)).status).toBe(404)
        expect((await share(reviewer)).status).toBe(200)
        const turn = ops.submitTurn.output.parse(
          (
            await f.call(
              'submitTurn',
              {
                conversationId: room.id,
                mode: { kind: 'new-plan', title: 'Verification' },
                text: 'Check code expiry',
                requestId: randomUUID()
              },
              authorToken
            )
          ).body
        )
        await expect
          .poll(
            async () =>
              ops.getTurn.output.parse(
                (await f.call('getTurn', { turnId: turn.id }, authorToken)).body
              ).attempt.state.kind,
            { timeout: 15000 }
          )
          .toBe('completed')
        const plan = ops.listPlans.output.parse((await f.call('listPlans', { projectId })).body)
          .items[0]
        if (!plan) throw new Error('Expected generated plan')
        const scope = { planId: plan.id, projectId }
        const get = async (token = f.token) =>
          ops.getContributionReview.output.parse(
            (await f.call('getContributionReview', scope, token)).body
          )
        const write = (action: ContributionAction, token = f.token, requestId = randomUUID()) =>
          f.call('updateContributionReview', { ...scope, requestId, action }, token)
        expect((await write({ kind: 'add-member', subject: spectator })).status).toBe(200)
        expect((await write({ kind: 'assign', executor: contributor, reviewer })).status).toBe(200)
        let revision = 0
        const work = async (action: WorkAction, token: string, ok = true) => {
          const result = await f.call(
            'updatePlanWork',
            {
              planId: plan.id,
              version: 1,
              expectedRevision: revision,
              requestId: randomUUID(),
              action
            },
            token
          )
          expect(result.status).toBe(ok ? 200 : 404)
          if (ok) revision++
        }
        // Older work events allowed a source ID without a foreign key.
        await f.database.pool.query(
          `SELECT project_assistant.import_work_self_review(
            jsonb_populate_record(NULL::project_assistant.plan_work_events,$1::jsonb))`,
          [
            JSON.stringify({
              plan_id: plan.id,
              version: 1,
              source_id: randomUUID(),
              actor: contributor,
              action: { kind: 'self-review', dimension: 'risk' }
            })
          ]
        )
        expect((await get()).reviews).toEqual([])
        const source = { kind: 'message' as const, messageId: turn.messageId }
        const rating = {
          kind: 'rate',
          version: 1,
          source,
          dimension: 'risk',
          grade: 'meets',
          reason: 'Identified expiry'
        } as const
        await work(
          {
            kind: 'self-review',
            messageId: turn.messageId,
            dimension: 'risk',
            grade: 'meets',
            reason: 'Identified expiry'
          },
          authorToken
        )
        expect((await write(rating, authorToken)).status).toBe(409)
        expect((await write(rating, spectatorToken)).status).toBe(404)
        const requestId = randomUUID()
        const results = await Promise.all([
          write(rating, reviewerToken, requestId),
          write(rating, reviewerToken, requestId)
        ])
        expect(results.map((r) => r.status)).toEqual([200, 200])
        expect((await get(spectatorToken)).reviews).toHaveLength(0)
        expect((await get(spectatorToken)).summary).toEqual([])
        const view = await get(authorToken)
        expect(view.summary).toHaveLength(2)
        const peer = view.reviews.find((review) => !review.self)
        if (!peer) throw new Error('Expected peer assessment')
        expect(peer.subject).toBe(contributor)
        expect(
          (
            await write(
              {
                kind: 'dispute',
                reviewId: peer.id,
                expectedRevision: 1,
                reason: 'Added a failing example'
              },
              authorToken
            )
          ).status
        ).toBe(200)
        expect((await get()).summary.filter((s) => !s.self)).toEqual([])
        const resolve = {
          kind: 'resolve',
          reviewId: peer.id,
          expectedRevision: 2,
          reason: 'Reproduced and fixed',
          grade: 'exceeds'
        } as const
        expect((await write(resolve, authorToken)).status).toBe(404)
        expect((await write(resolve, reviewerToken)).status).toBe(404)
        expect((await write(resolve)).status).toBe(200)
        expect((await write(resolve)).status).toBe(409)
        expect((await get()).summary).toContainEqual({
          subject: contributor,
          dimension: 'risk',
          grade: 'exceeds',
          self: false,
          count: 1
        })
        const historyInput = { ...scope, reviewId: peer.id }
        const history = ops.listContributionHistory.output.parse(
          (await f.call('listContributionHistory', historyInput, authorToken)).body
        )
        expect(history.history.map((r) => r.kind)).toEqual(['resolve', 'dispute', 'rate'])
        expect((await f.call('listContributionHistory', historyInput, spectatorToken)).status).toBe(
          404
        )
        expect((await write({ ...rating, dimension: 'decision' }, authorToken)).status).toBe(200)
        expect(
          (
            await f.call(
              'updatePlanWork',
              {
                planId: plan.id,
                version: 1,
                expectedRevision: revision,
                requestId: randomUUID(),
                action: {
                  kind: 'self-review',
                  messageId: turn.messageId,
                  dimension: 'decision',
                  grade: 'meets',
                  reason: 'Chosen option'
                }
              },
              authorToken
            )
          ).status
        ).toBe(409)
        await work(
          { kind: 'approve', reason: 'Ready', criteria: ['Reject expired codes'] },
          reviewerToken
        )
        const drafts = async (token = f.token) =>
          ops.getContributionReview.output.parse(
            (await f.call('getContributionReview', { ...scope, includeDrafts: true }, token)).body
          ).drafts ?? []
        await expect
          .poll(async () => (await drafts()).map((d) => d.quote), { timeout: 5000 })
          .toEqual(['Check code expiry'])
        const [discussion] = await drafts()
        expect(discussion?.subject).toBe(contributor)
        expect(await drafts(spectatorToken)).toEqual([])
        await work({ kind: 'create-task' }, authorToken)
        await work({ kind: 'start' }, authorToken)
        const link = ops.connectExecutionAgent.output.parse(
          (
            await f.call(
              'connectExecutionAgent',
              {
                planId: plan.id,
                expectedRevision: revision
              },
              authorToken
            )
          ).body
        )
        const readContext = () =>
          fetch(f.base + link.endpoint, {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + link.token, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'tools/call',
              params: { name: 'get_task_context', arguments: {} }
            })
          })
        expect((await readContext()).status).toBe(200)
        expect((await write({ kind: 'assign', executor: reviewer, reviewer })).status).toBe(200)
        expect((await write({ kind: 'assign', executor: contributor, reviewer })).status).toBe(200)
        expect((await readContext()).status).toBe(401)
        await work(
          { kind: 'submit', artifact: 'fix-1', evidence: 'Expiry test passes' },
          authorToken
        )
        const delivery = revision
        const inspection = {
          kind: 'inspect',
          submission: delivery,
          checks: [{ criterion: 'Reject expired codes', passed: true, note: 'Verified' }]
        } as const
        const checks = [...inspection.checks]
        await work({ ...inspection, checks }, authorToken, false)
        await work({ ...inspection, checks }, reviewerToken)
        const deliveryDrafts = async () => (await drafts()).filter((d) => d.source.kind === 'work')
        await expect
          .poll(async () => (await deliveryDrafts()).map((d) => d.quote).sort(), { timeout: 5000 })
          .toEqual(['Expiry test passes', 'Verified'])
        expect((await get()).summary.some((s) => s.dimension === 'delivery')).toBe(false)
        const confirm = {
          kind: 'confirm-drafts',
          selections: (await deliveryDrafts()).map((d) => ({ id: d.id, grade: 'meets' as const }))
        } as const
        expect((await write(confirm, spectatorToken)).status).toBe(404)
        const confirmationId = randomUUID()
        const confirmations = await Promise.all([
          write(confirm, f.token, confirmationId),
          write(confirm, f.token, confirmationId)
        ])
        expect(confirmations.map((r) => r.status)).toEqual([200, 200])
        expect((await write(confirm)).status).toBe(409)
        expect(await deliveryDrafts()).toEqual([])
        await f.database.pool.query(
          'INSERT INTO project_assistant.withdrawn_messages(message_id) VALUES ($1)',
          [turn.messageId]
        )
        expect((await f.call('listContributionHistory', historyInput, authorToken)).status).toBe(
          404
        )
        expect(await drafts()).toEqual([])
        if (!discussion) throw new Error('Expected discussion draft')
        expect(
          (
            await write({
              kind: 'confirm-drafts',
              selections: [{ id: discussion.id, grade: 'meets' }]
            })
          ).status
        ).toBe(409)
        expect((await get()).summary.map((s) => s.dimension).sort()).toEqual([
          'delivery',
          'inspection'
        ])
        const messages = ops.listMessages.output.parse(
          (await f.call('listMessages', { conversationId: room.id, limit: 20 }, authorToken)).body
        )
        expect(messages.items.map((m) => m.id)).not.toContain(turn.messageId)
        expect((await write(rating, reviewerToken, requestId)).status).toBe(404)
        expect((await write({ kind: 'revoke-member', subject: contributor })).status).toBe(200)
        expect((await f.call('getPlanWork', { planId: plan.id }, authorToken)).status).toBe(404)
        expect((await f.call('getContributionReview', scope, authorToken)).status).toBe(404)
        expect((await get()).executor).toBe(f.subject)
        const secondRoom = ops.createConversation.output.parse(
          (
            await f.call('createConversation', {
              projectId,
              title: 'New assignment',
              requestId: randomUUID()
            })
          ).body
        )
        expect(
          (
            await f.call('shareProjectRoom', {
              projectId,
              conversationId: secondRoom.id,
              subject: contributor,
              requestId: randomUUID()
            })
          ).status
        ).toBe(200)
        expect(
          (await f.call('listMessages', { conversationId: secondRoom.id, limit: 20 }, authorToken))
            .status
        ).toBe(200)
        expect(
          (await f.call('listMessages', { conversationId: room.id, limit: 20 }, authorToken)).status
        ).toBe(404)
        expect(
          (await f.call('getPlanVersion', { planId: plan.id, version: 1 }, authorToken)).status
        ).toBe(404)
        expect((await f.call('getContributionReview', scope, authorToken)).status).toBe(404)
        const restored = ops.listConversations.output.parse(
          (await f.call('listConversations', { projectId, limit: 20 }, authorToken)).body
        )
        expect(restored.items.map((c) => c.id)).not.toContain(room.id)
        expect(restored.items.map((c) => c.id)).toContain(secondRoom.id)
        expect(
          ops.listPlans.output.parse((await f.call('listPlans', { projectId }, authorToken)).body)
            .items
        ).toEqual([])
        expect((await share(contributor)).status).toBe(200)
        expect((await get(authorToken)).summary).toContainEqual({
          subject: contributor,
          dimension: 'delivery',
          grade: 'meets',
          self: false,
          count: 1
        })
      } finally {
        await f.close()
      }
    }, 30000)
  }
)
