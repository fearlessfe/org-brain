import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { OperationSchemas, API_PREFIX } from '@orca-cloud/project-assistant-contract'
import { createBackendHttpFixture } from '../../test-support/backend-http-fixture.js'

it.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'binds a chat execution and its MCP grant to the claiming host and active turn',
  async () => {
    const f = await createBackendHttpFixture()
    try {
      const project = OperationSchemas.createProject.output.parse(
        (await f.call('createProject', { name: 'CLI', requestId: randomUUID() })).body
      )
      const room = OperationSchemas.createConversation.output.parse(
        (
          await f.call('createConversation', {
            projectId: project.id,
            title: 'Discussion',
            requestId: randomUUID()
          })
        ).body
      )
      const pair = async (label: string) =>
        OperationSchemas.pairExecutionHost.output.parse(
          (await f.call('pairExecutionHost', { projectId: project.id, label })).body
        )
      const host = await pair('repo')
      const other = await pair('other')
      const workerId = randomUUID()
      const post = (path: string, token: string, body: unknown) =>
        fetch(f.base + path, {
          method: 'POST',
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
          body: JSON.stringify(body)
        })
      const poll = { kind: 'poll', workerId, roomAgents: ['codex', 'kimi', 'agy'] }
      await post(host.endpoint, host.token, poll)
      const turn = OperationSchemas.submitTurn.output.parse(
        (
          await f.call('submitTurn', {
            requestId: randomUUID(),
            conversationId: room.id,
            mode: { kind: 'chat' },
            text: '@host repo\n请用 Codex 出方案，Kimi 执行，agy review'
          })
        ).body
      )
      const job = async () => (await (await post(host.endpoint, host.token, poll)).json()).job
      await expect.poll(job, { timeout: 20000 }).toMatchObject({ room: true })
      const claim = await job()
      expect(await job()).toEqual(claim)
      const context = () =>
        post(API_PREFIX + '/room-cli/mcp', claim.contextToken, {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'get_task_context', arguments: {} }
        })
      const receipt = await (await context()).json()
      expect(JSON.parse(receipt.result.content[0].text).stages).toEqual([
        { agent: 'codex', instruction: '出方案' },
        { agent: 'kimi', instruction: '执行' },
        { agent: 'agy', instruction: 'review' }
      ])
      expect(
        (
          await post(other.endpoint, other.token, {
            kind: 'room-result',
            workerId,
            runId: claim.runId,
            answer: 'foreign'
          })
        ).status
      ).toBe(404)
      expect(
        (
          await f.call('cancelTurn', {
            turnId: turn.id,
            expectedAttemptId: turn.attempt.id,
            requestId: randomUUID()
          })
        ).status
      ).toBe(200)
      expect(await job()).toBeNull()
      expect((await context()).status).toBe(401)
    } finally {
      await f.close()
    }
  }
)
