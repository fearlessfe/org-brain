import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  API_PREFIX,
  CapabilitiesSchema,
  OperationSchemas,
  ProjectChangePageSchema
} from '@orca-cloud/project-assistant-contract'
import { createBackendHttpFixture, fixtureToken } from '../test-support/backend-http-fixture.js'

const terminal = new Set(['completed', 'failed', 'cancelled', 'interrupted'])
describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'production backend HTTP composition',
  () => {
    let fixture: Awaited<ReturnType<typeof createBackendHttpFixture>>
    beforeAll(async () => {
      fixture = await createBackendHttpFixture({ semanticProtocol: true })
    })
    afterAll(async () => {
      await fixture?.close()
    })
    async function project() {
      const input = { requestId: randomUUID(), name: 'Production composition' }
      const first = await fixture.call('createProject', input)
      expect(first.status).toBe(200)
      expect(await fixture.call('createProject', input)).toEqual(first)
      const project = OperationSchemas.createProject.output.parse(first.body)
      const conversation = OperationSchemas.createConversation.output.parse(
        (
          await fixture.call('createConversation', {
            projectId: project.id,
            requestId: randomUUID(),
            title: 'Conversation'
          })
        ).body
      )
      return { project, conversation }
    }
    async function waitForTurn(turnId: string) {
      await expect
        .poll(
          async () =>
            terminal.has(
              OperationSchemas.getTurn.output.parse(
                (await fixture.call('getTurn', { turnId })).body
              ).attempt.state.kind
            ),
          { timeout: 10000 }
        )
        .toBe(true)
      return OperationSchemas.getTurn.output.parse((await fixture.call('getTurn', { turnId })).body)
    }
    async function changes(projectId: string, after = 0, token = fixture.token) {
      return fetch(`${fixture.base}${API_PREFIX}/projects/${projectId}/changes`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ after })
      })
    }

    it('runs context→real SDK input→plan versions→notification replay through the production server', async () => {
      const { project: p, conversation } = await project()
      const context = OperationSchemas.patchContext.output.parse(
        (
          await fixture.call('patchContext', {
            projectId: p.id,
            requestId: randomUUID(),
            expectedVersion: 0,
            patch: [
              {
                kind: 'add',
                category: 'constraint',
                text: 'Build only the web version',
                source: { kind: 'manual' }
              }
            ]
          })
        ).body
      )
      await expect
        .poll(
          async () =>
            (
              await fixture.database.pool.query(
                'SELECT state FROM project_assistant.memory_bindings WHERE project_id=$1',
                [p.id]
              )
            ).rows.map((row) => row.state),
          { timeout: 10000 }
        )
        .toEqual(['synced'])
      const submitted = OperationSchemas.submitTurn.output.parse(
        (
          await fixture.call('submitTurn', {
            conversationId: conversation.id,
            requestId: randomUUID(),
            text: 'Build only the web version',
            mode: { kind: 'new-plan', title: 'Web launch' }
          })
        ).body
      )
      expect((await waitForTurn(submitted.id)).attempt.state.kind).toBe('completed')
      const plans = OperationSchemas.listPlans.output.parse(
        (await fixture.call('listPlans', { projectId: p.id })).body
      )
      const plan = plans.items[0]
      if (!plan) throw new Error('Missing plan')
      const version = OperationSchemas.getPlanVersion.output.parse(
        (await fixture.call('getPlanVersion', { planId: plan.id, version: 1 })).body
      )
      const snapshot = OperationSchemas.getSnapshot.output.parse(
        (await fixture.call('getSnapshot', { snapshotId: version.snapshotId })).body
      )
      expect(snapshot.context).toEqual(context)
      expect(snapshot.memory).toMatchObject({
        kind: 'available',
        mode: 'semantic',
        records: [
          { text: 'Build only the web version', sources: [{ contextVersion: context.version }] }
        ]
      })
      expect(snapshot.input.templateVersion).toBe('project-plan-input-v3')
      expect(snapshot.input.messages[0]?.content).toContain('Build only the web version')
      expect(snapshot.input.system).toContain('complete Markdown project plan')
      const request = fixture.requests.filter((entry) => entry.path === '/v1/messages').at(-1)
      expect(JSON.stringify(request?.body)).toContain('Build only the web version')
      expect(JSON.stringify(request?.body)).toContain('complete Markdown project plan')
      const revision = OperationSchemas.submitTurn.output.parse(
        (
          await fixture.call('submitTurn', {
            conversationId: conversation.id,
            requestId: randomUUID(),
            text: 'Revise the steps',
            mode: { kind: 'revise-plan', planId: plan.id, expectedPlanVersion: 1 }
          })
        ).body
      )
      expect((await waitForTurn(revision.id)).attempt.state.kind).toBe('completed')
      const versions = OperationSchemas.listPlanVersions.output.parse(
        (await fixture.call('listPlanVersions', { planId: plan.id })).body
      )
      expect(versions.items.map((item) => item.version)).toEqual([1, 2])
      expect(versions.items[0]).toEqual(version)
      const v2 = versions.items[1]
      if (!v2) throw new Error('Missing revision')
      const revisedSnapshot = OperationSchemas.getSnapshot.output.parse(
        (await fixture.call('getSnapshot', { snapshotId: v2.snapshotId })).body
      )
      expect(revisedSnapshot.plan).toMatchObject({
        planId: plan.id,
        version: 1,
        markdown: version.markdown
      })
      const events = ProjectChangePageSchema.parse(await (await changes(p.id)).json())
      expect(events.items.map((item) => item.kind)).toEqual(
        expect.arrayContaining(['project', 'conversation', 'context', 'plan', 'turn'])
      )
      expect(events.items.filter((item) => item.kind === 'project')).toHaveLength(1)
      expect(events.items.filter((item) => item.kind === 'plan')).toHaveLength(2)
      const latest = events.items.at(-1)?.sequence ?? 0
      expect(
        ProjectChangePageSchema.parse(await (await changes(p.id, latest)).json()).items
      ).toEqual([])
      await expect
        .poll(
          async () =>
            Number(
              (
                await fixture.database.pool.query(
                  'SELECT count(*) FROM project_assistant.project_changes WHERE project_id=$1 AND published_at IS NULL',
                  [p.id]
                )
              ).rows[0]?.count
            ),
          { timeout: 10000 }
        )
        .toBe(0)
      expect(JSON.stringify(fixture.broadcasts)).not.toContain('Build only the web version')
      expect(JSON.stringify(fixture.broadcasts)).not.toContain('Web launch')
      const foreignToken = await fixtureToken(fixture.secret, randomUUID())
      expect(
        (await fixture.call('getSnapshot', { snapshotId: version.snapshotId }, foreignToken)).status
      ).toBe(404)
      expect(
        (await fixture.call('getPlanVersion', { planId: plan.id, version: 1 }, foreignToken)).status
      ).toBe(404)
      expect((await changes(p.id, 0, foreignToken)).status).toBe(404)
      const streamCount = fixture.requests.filter((entry) => entry.path === '/v1/messages').length
      const stream = await fetch(`${fixture.base}${API_PREFIX}/turns/${submitted.id}/events`, {
        headers: { Authorization: `Bearer ${fixture.token}` }
      })
      expect(await stream.text()).toContain('completed')
      expect(fixture.requests.filter((entry) => entry.path === '/v1/messages')).toHaveLength(
        streamCount
      )
    }, 20000)

    it('keeps model truncation as a failed attempt without a formal plan or assistant message', async () => {
      const { project: p, conversation } = await project()
      fixture.setModelMode('length')
      try {
        const turn = OperationSchemas.submitTurn.output.parse(
          (
            await fixture.call('submitTurn', {
              conversationId: conversation.id,
              requestId: randomUUID(),
              text: 'Create a plan',
              mode: { kind: 'new-plan', title: 'No truncated plan' }
            })
          ).body
        )
        expect((await waitForTurn(turn.id)).attempt.state).toMatchObject({
          kind: 'failed',
          error: { code: 'model-failed' }
        })
        expect(
          OperationSchemas.listPlans.output.parse(
            (await fixture.call('listPlans', { projectId: p.id })).body
          ).items
        ).toEqual([])
        expect(
          OperationSchemas.listMessages.output.parse(
            (await fixture.call('listMessages', { conversationId: conversation.id })).body
          ).items
        ).toHaveLength(1)
      } finally {
        fixture.setModelMode('complete')
      }
    })

    it('rolls back context, receipt and memory outbox when the production notification write fails', async () => {
      const { project: p } = await project()
      const requestId = randomUUID()
      await fixture.database.pool
        .query(`CREATE FUNCTION project_assistant.fail_context_notice() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.kind='context' THEN RAISE EXCEPTION 'fixture notice failure'; END IF; RETURN NEW; END; $$;
      CREATE TRIGGER fail_context_notice BEFORE INSERT ON project_assistant.project_changes FOR EACH ROW EXECUTE FUNCTION project_assistant.fail_context_notice()`)
      try {
        expect(
          await fixture.call('patchContext', {
            projectId: p.id,
            requestId,
            expectedVersion: 0,
            patch: [
              {
                kind: 'add',
                category: 'background',
                text: 'Must rollback',
                source: { kind: 'manual' }
              }
            ]
          })
        ).toMatchObject({ status: 503 })
        expect(
          OperationSchemas.getContext.output.parse(
            (await fixture.call('getContext', { projectId: p.id })).body
          ).version
        ).toBe(0)
        expect(
          (
            await fixture.database.pool.query(
              'SELECT id FROM project_assistant.context_sync_outbox WHERE project_id=$1',
              [p.id]
            )
          ).rows
        ).toEqual([])
        expect(
          (
            await fixture.database.pool.query(
              'SELECT request_id FROM project_assistant.operation_receipts WHERE request_id=$1',
              [requestId]
            )
          ).rows
        ).toEqual([])
      } finally {
        await fixture.database.pool.query(
          'DROP TRIGGER fail_context_notice ON project_assistant.project_changes; DROP FUNCTION project_assistant.fail_context_notice()'
        )
      }
    })

    it('reports adapter capabilities accurately and exposes validated proposal operations', async () => {
      const capabilities = CapabilitiesSchema.parse(
        await (await fetch(`${fixture.base}${API_PREFIX}/capabilities`)).json()
      )
      expect(capabilities.model.kind).toBe('supported')
      expect(capabilities.semanticRecall).toEqual({
        kind: 'supported',
        revision: 'memory-core-orca-semantic-v1'
      })
      expect((await fixture.call('listProposals', { projectId: randomUUID() })).status).toBe(404)
      expect((await fixture.call('resolveProposal', {})).status).toBe(400)
    })
  }
)
