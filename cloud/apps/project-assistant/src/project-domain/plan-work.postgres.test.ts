import { randomUUID } from 'node:crypto'
import { describe, it, expect } from 'vitest'
import { OperationSchemas, type WorkAction } from '@orca-cloud/project-assistant-contract'
import { createBackendHttpFixture, fixtureToken } from '../../test-support/backend-http-fixture.js'

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'plan review, manual delivery and source attribution',
  () => {
    it('retains decisions and both inspections, and hides a withdrawn contribution', async () => {
      const f = await createBackendHttpFixture()
      try {
        const project = OperationSchemas.createProject.output.parse(
          (await f.call('createProject', { name: 'Review work', requestId: randomUUID() })).body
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
              mode: { kind: 'new-plan', title: 'Login' },
              text: 'Reject expired codes',
              requestId: randomUUID()
            })
          ).body
        )
        await expect
          .poll(
            async () =>
              OperationSchemas.getTurn.output.parse(
                (await f.call('getTurn', { turnId: turn.id })).body
              ).attempt.state.kind,
            { timeout: 20000 }
          )
          .toBe('completed')
        const [plan] = OperationSchemas.listPlans.output.parse(
          (await f.call('listPlans', { projectId: project.id })).body
        ).items
        if (!plan) throw new Error('Expected saved plan')
        const read = async () =>
          OperationSchemas.getPlanWork.output.parse(
            (await f.call('getPlanWork', { planId: plan.id })).body
          )
        let revision = 0
        const write = async (action: WorkAction) => {
          const payload = {
            planId: plan.id,
            version: 1,
            expectedRevision: revision,
            requestId: randomUUID(),
            action
          }
          const response = await f.call('updatePlanWork', payload)
          expect(response.status).toBe(200)
          expect(await f.call('updatePlanWork', payload)).toEqual(response)
          revision++
        }
        expect((await read()).stage).toBe('discussion')
        expect(
          (
            await f.call(
              'getPlanWork',
              { planId: plan.id },
              await fixtureToken(f.secret, randomUUID())
            )
          ).status
        ).toBe(404)
        await write({ kind: 'defer', reason: 'Wait for identity provider' })
        const score = {
          kind: 'self-review',
          messageId: turn.messageId,
          dimension: 'risk',
          grade: 'meets',
          reason: 'Identified expiry'
        } as const
        const messages = OperationSchemas.listMessages.output.parse(
          (await f.call('listMessages', { conversationId: room.id })).body
        )
        const reply = messages.items.find((message) => message.author.kind === 'assistant')
        if (!reply) throw new Error('Expected assistant reply')
        expect(
          (
            await f.call('updatePlanWork', {
              planId: plan.id,
              version: 1,
              expectedRevision: revision,
              requestId: randomUUID(),
              action: { ...score, messageId: reply.id }
            })
          ).status
        ).toBe(400)
        await write(score)
        expect(await read()).toMatchObject({
          stage: 'deferred',
          taskId: null,
          events: [{ action: score }, { action: { kind: 'defer' } }]
        })
        expect(
          (
            await f.call('updatePlanWork', {
              planId: plan.id,
              version: 1,
              expectedRevision: revision,
              requestId: randomUUID(),
              action: score
            })
          ).status
        ).toBe(409)
        await write({
          kind: 'approve',
          reason: 'Provider ready',
          criteria: ['Reject expired codes']
        })
        const stale = await f.call('updatePlanWork', {
          planId: plan.id,
          version: 1,
          expectedRevision: 0,
          requestId: randomUUID(),
          action: { kind: 'create-task' }
        })
        expect(stale.status).toBe(409)
        await write({ kind: 'create-task' })
        const patch = (expectedVersion: number, text: string) =>
          f.call('patchContext', {
            projectId: project.id,
            expectedVersion,
            requestId: randomUUID(),
            patch: [{ kind: 'add', category: 'constraint', source: { kind: 'manual' }, text }]
          })
        expect((await patch(0, 'Use the approved provider')).status).toBe(200)
        await write({ kind: 'start' })
        expect((await patch(1, 'Constraint for the next attempt')).status).toBe(200)
        const connect = async () =>
          OperationSchemas.connectExecutionAgent.output.parse(
            (await f.call('connectExecutionAgent', { planId: plan.id, expectedRevision: revision }))
              .body
          )
        const denied = await f.call(
          'connectExecutionAgent',
          { planId: plan.id, expectedRevision: revision },
          await fixtureToken(f.secret, randomUUID())
        )
        expect(denied.status).toBe(404)
        const grant = await connect()
        const rpc = async (token: string, method: string, params: unknown) =>
          fetch(f.base + grant.endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
          })
        const invoke = async (name: string, args: Record<string, unknown>) => {
          const res = await rpc(grant.token, 'tools/call', { name, arguments: args })
          expect(res.status).toBe(200)
          const body = await res.json()
          expect(body.result.isError).toBeUndefined()
          return JSON.parse(body.result.content[0].text)
        }
        expect((await rpc('0'.repeat(64), 'tools/list', {})).status).toBe(401)
        expect((await (await rpc(grant.token, 'tools/list', {})).json()).result.tools).toHaveLength(
          3
        )
        expect(await invoke('get_task_context', {})).toMatchObject({
          attempt: revision,
          version: 1,
          contextVersion: 1,
          entries: [{ category: 'constraint', excerpt: 'Use the approved provider' }],
          criteria: ['Reject expired codes']
        })
        const entryResults = await invoke('search_project_context', { query: 'approved provider' })
        expect(entryResults.entries).toHaveLength(1)
        expect(await invoke('read_context_source', { ref: entryResults.entries[0].ref })).toEqual({
          text: 'Use the approved provider',
          nextOffset: null
        })
        f.proxy.setSearchResults({
          messages: [{ content: 'Reject expired codes' }, { content: 'PRIVATE FOREIGN MATCH' }]
        })
        const search = await invoke('search_project_context', { query: 'opaque semantic query' })
        expect(search).toMatchObject({
          memoryStatus: 'available',
          messages: [{ ref: 'message:' + turn.messageId, recalled: true }]
        })
        expect(JSON.stringify(search)).not.toContain('PRIVATE FOREIGN MATCH')
        expect(await invoke('read_context_source', { ref: search.messages[0].ref })).toEqual({
          text: 'Reject expired codes',
          nextOffset: null
        })
        const original = {
          messageId: turn.messageId,
          author: { kind: 'user', subject: f.subject },
          text: 'Reject expired codes'
        }
        const line = JSON.stringify(original)
        const searchRemote = async (messages: unknown[]) => {
          f.proxy.setSearchResults({ messages })
          return (await invoke('search_project_context', { query: 'opaque semantic query' }))
            .messages
        }
        expect(
          await searchRemote([
            {
              id: randomUUID(),
              role: 'user',
              score: 0.98,
              content: JSON.stringify({ context: { entries: [] } }) + '\n' + line
            }
          ])
        ).toEqual([{ ref: 'message:' + turn.messageId, excerpt: original.text, recalled: true }])
        expect(
          await searchRemote([
            { id: turn.messageId, role: 'assistant', content: line },
            {
              role: 'user',
              content: JSON.stringify({ ...original, text: 'Someone else said this' })
            },
            {
              role: 'user',
              content: JSON.stringify({
                ...original,
                author: { kind: 'user', subject: randomUUID() }
              })
            },
            {
              role: 'user',
              content: JSON.stringify({ ...original, messageId: randomUUID(), text: line })
            },
            { role: 'user', content: 'Quoted ID: ' + turn.messageId },
            { messageId: turn.messageId, content: 'Another message' },
            { role: 'user', content: original.text, author: randomUUID() },
            { role: 'user', content: JSON.stringify({ ...original, text: 'invalid\u0000source' }) }
          ])
        ).toEqual([])
        await f.database.pool.query(
          "UPDATE project_assistant.execution_context_grants SET expires_at=clock_timestamp()-interval '1 minute' WHERE plan_id=$1",
          [plan.id]
        )
        expect((await rpc(grant.token, 'tools/list', {})).status).toBe(401)
        const replaced = await connect()
        const replacement = await connect()
        expect((await rpc(replaced.token, 'tools/list', {})).status).toBe(401)
        expect((await rpc(grant.token, 'tools/list', {})).status).toBe(401)
        await write({ kind: 'submit', artifact: 'Change v1', evidence: 'Valid-code test' })
        expect((await rpc(replacement.token, 'tools/list', {})).status).toBe(401)
        const wrongSubmission = await f.call('updatePlanWork', {
          planId: plan.id,
          version: 1,
          expectedRevision: revision,
          requestId: randomUUID(),
          action: {
            kind: 'inspect',
            submission: revision - 1,
            checks: [{ criterion: 'Reject expired codes', passed: true, note: 'Wrong version' }]
          }
        })
        expect(wrongSubmission.status).toBe(400)
        await write({
          kind: 'inspect',
          submission: revision,
          checks: [
            { criterion: 'Reject expired codes', passed: false, note: 'Expired code accepted' }
          ]
        })
        expect((await read()).stage).toBe('rework')
        await write({ kind: 'start' })
        expect((await rpc(replacement.token, 'tools/list', {})).status).toBe(401)
        const secondAttempt = await connect()
        await f.database.pool.query(
          'INSERT INTO project_assistant.withdrawn_messages(message_id) VALUES ($1)',
          [turn.messageId]
        )
        expect(
          (
            await rpc(secondAttempt.token, 'tools/call', {
              name: 'read_context_source',
              arguments: { ref: 'message:' + turn.messageId }
            })
          ).status
        ).toBe(401)
        await write({ kind: 'submit', artifact: 'Change v2', evidence: 'Expiry regression test' })
        await write({
          kind: 'inspect',
          submission: revision,
          checks: [{ criterion: 'Reject expired codes', passed: true, note: 'Expiry enforced' }]
        })
        const done = await read()
        expect(done.stage).toBe('accepted')
        expect(
          done.events.filter((e) => e.action.kind === 'start').map((e) => e.executionContextVersion)
        ).toEqual([2, 1])
        expect(done.events.filter((e) => e.action.kind === 'inspect')).toHaveLength(2)
        expect((await read()).events.some((e) => e.action.kind === 'self-review')).toBe(false)
      } finally {
        await f.close()
      }
    }, 30000)
  }
)
