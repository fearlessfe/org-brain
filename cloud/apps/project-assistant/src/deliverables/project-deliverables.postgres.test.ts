import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Pool } from 'pg'
import { describe, expect, it } from 'vitest'
import {
  OperationSchemas,
  type Result,
  type WorkAction
} from '@orca-cloud/project-assistant-contract'
import { createBackendHttpFixture, fixtureToken } from '../../test-support/backend-http-fixture.js'
import { createLocalDeliverableObjectRoutes } from './local-object-routes.js'
import { createLocalDeliverableObjectStorage } from './local-object-storage.js'
import { createProjectDeliverableDomain } from './project-deliverables.js'

function unwrap<T>(result: Result<T>): T {
  if (result.kind === 'error') throw new Error(result.error.code)
  return result.value
}

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'project deliverable revisions',
  { timeout: 30_000 },
  () => {
    it('binds immutable ready revisions to submissions and rework context', async () => {
      const f = await createBackendHttpFixture()
      const root = await mkdtemp(path.join(tmpdir(), 'orca-project-deliverables-'))
      const pool = new Pool({ connectionString: f.database.runtimeUrl, max: 1 })
      try {
        const project = OperationSchemas.createProject.output.parse(
          (await f.call('createProject', { name: 'Media delivery', requestId: randomUUID() })).body
        )
        const room = OperationSchemas.createConversation.output.parse(
          (
            await f.call('createConversation', {
              projectId: project.id,
              title: 'Review',
              requestId: randomUUID()
            })
          ).body
        )
        const turn = OperationSchemas.submitTurn.output.parse(
          (
            await f.call('submitTurn', {
              conversationId: room.id,
              mode: { kind: 'new-plan', title: 'Launch video' },
              text: 'Publish an accurate launch video',
              requestId: randomUUID()
            })
          ).body
        )
        await expect
          .poll(
            async () =>
              OperationSchemas.getTurn.output.parse(
                (await f.call('getTurn', { turnId: turn.id })).body
              ).attempt.state.kind
          )
          .toBe('completed')
        const [plan] = OperationSchemas.listPlans.output.parse(
          (await f.call('listPlans', { projectId: project.id })).body
        ).items
        if (!plan) throw new Error('Expected saved plan')
        let workRevision = 0
        const write = async (action: WorkAction) => {
          const response = await f.call('updatePlanWork', {
            planId: plan.id,
            version: 1,
            expectedRevision: workRevision,
            requestId: randomUUID(),
            action
          })
          expect(response.status).toBe(200)
          workRevision++
        }
        await write({ kind: 'approve', reason: 'Ready', criteria: ['Video is accurate'] })
        await write({ kind: 'create-task' })
        await write({ kind: 'start' })

        const config = {
          kind: 'local' as const,
          root,
          publicUrl: 'http://127.0.0.1:4319',
          signingSecret: 'test-only-project-deliverable-signing-secret'
        }
        const storage = createLocalDeliverableObjectStorage(config)
        const objects = createLocalDeliverableObjectRoutes(config)
        const domain = createProjectDeliverableDomain(pool, storage)
        const identity = {
          kind: 'project-assistant-user' as const,
          issuer: 'http://localhost/auth/v1',
          subject: project.owner
        }
        const content = Buffer.from('# Launch notes\n\nFirst reviewed cut.\n')
        const created = unwrap(
          await domain.createProjectDeliverable({
            identity,
            input: {
              projectId: project.id,
              planId: plan.id,
              title: 'Launch notes',
              fileName: 'notes.md',
              mediaType: 'text/markdown',
              byteSize: content.length,
              sha256: createHash('sha256').update(content).digest('hex'),
              requestId: randomUUID()
            }
          })
        )
        const first = created.revision
        const reference = {
          deliverableId: first.deliverableId,
          revisionId: first.id,
          role: 'primary' as const
        }
        const premature = await f.call('updatePlanWork', {
          planId: plan.id,
          version: 1,
          expectedRevision: workRevision,
          requestId: randomUUID(),
          action: {
            kind: 'submit',
            artifact: 'Launch notes',
            evidence: 'Reviewed',
            deliverables: [reference]
          }
        })
        expect(premature.status).toBe(400)

        const uploadUrl = new URL(created.upload.url)
        expect(
          (
            await objects.request(`${uploadUrl.pathname}${uploadUrl.search}`, {
              method: 'PUT',
              headers: created.upload.headers,
              body: content
            })
          ).status
        ).toBe(200)
        unwrap(
          await domain.completeProjectDeliverableUpload({
            identity,
            input: { revisionId: first.id, requestId: randomUUID() }
          })
        )
        expect(
          unwrap(
            await domain.getProjectDeliverablePreview({ identity, input: { revisionId: first.id } })
          )
        ).toMatchObject({ preview: { kind: 'text', text: content.toString() } })
        await write({
          kind: 'submit',
          artifact: 'Launch notes',
          evidence: 'Reviewed',
          deliverables: [reference]
        })
        const submission = workRevision

        const replacement = Buffer.from('# Launch notes\n\nSecond unreviewed cut.\n')
        const revised = unwrap(
          await domain.createProjectDeliverableRevision({
            identity,
            input: {
              deliverableId: first.deliverableId,
              fileName: 'notes-v2.md',
              mediaType: 'text/markdown',
              byteSize: replacement.length,
              sha256: createHash('sha256').update(replacement).digest('hex'),
              requestId: randomUUID()
            }
          })
        )
        const revisedUrl = new URL(revised.upload.url)
        expect(
          (
            await objects.request(`${revisedUrl.pathname}${revisedUrl.search}`, {
              method: 'PUT',
              headers: revised.upload.headers,
              body: replacement
            })
          ).status
        ).toBe(200)
        unwrap(
          await domain.completeProjectDeliverableUpload({
            identity,
            input: { revisionId: revised.revision.id, requestId: randomUUID() }
          })
        )
        await expect(
          pool.query(
            'UPDATE project_assistant.project_deliverable_revisions SET file_name=$2 WHERE id=$1',
            [first.id, 'overwritten.md']
          )
        ).rejects.toThrow('immutable')
        const submitted = OperationSchemas.getPlanWork.output.parse(
          (await f.call('getPlanWork', { planId: plan.id })).body
        )
        expect(
          submitted.events.find((event) => event.revision === submission)?.action
        ).toMatchObject({ kind: 'submit', deliverables: [reference] })

        await write({
          kind: 'inspect',
          submission,
          checks: [{ criterion: 'Video is accurate', passed: false, note: 'Revise the ending' }]
        })
        await write({ kind: 'start' })
        const grant = OperationSchemas.connectExecutionAgent.output.parse(
          (
            await f.call('connectExecutionAgent', {
              planId: plan.id,
              expectedRevision: workRevision
            })
          ).body
        )
        const rpc = await fetch(f.base + grant.endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${grant.token}` },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'get_task_context', arguments: {} }
          })
        })
        const body = await rpc.json()
        const context = JSON.parse(body.result.content[0].text)
        expect(context.rework.deliverables).toEqual([
          expect.objectContaining({
            revisionId: first.id,
            revision: 1,
            textExcerpt: content.toString()
          })
        ])
      } finally {
        await pool.end()
        await rm(root, { recursive: true, force: true })
        await f.close()
      }
    })
  }
)
