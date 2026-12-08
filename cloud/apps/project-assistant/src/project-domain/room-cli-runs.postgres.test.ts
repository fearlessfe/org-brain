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
      const catalog = await f.call('listProjects', { includeChangeSequence: true })
      const listed = OperationSchemas.listProjects.output
        .parse(catalog.body)
        .items.find((p) => p.id === project.id)
      const head = await f.database.pool.query(
        'SELECT sequence::float8 FROM project_assistant.project_change_counters WHERE project_id=$1',
        [project.id]
      )
      expect(listed?.changeSequence).toBe(head.rows[0]?.sequence)
      const host = await pair('repo')
      const other = await pair('repo')
      const workerId = randomUUID()
      const post = (path: string, token: string, body: unknown) =>
        fetch(f.base + path, {
          method: 'POST',
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
          body: JSON.stringify(body)
        })
      const poll = { kind: 'poll', workerId, roomStageAgents: ['codex', 'kimi', 'agy'] }
      await post(host.endpoint, host.token, poll)
      const otherWorkerId = randomUUID()
      await post(other.endpoint, other.token, { ...poll, workerId: otherWorkerId })
      const local = OperationSchemas.listExecutionHosts.output.parse(
        (
          await f.call('listExecutionHosts', {
            projectId: project.id,
            workerIds: [workerId]
          })
        ).body
      )
      expect(local.hosts.map((h) => h.id)).toEqual([host.hostId])
      expect(local.hosts[0]?.roomStageAgents).toEqual(['codex', 'kimi', 'agy'])
      const turn = OperationSchemas.submitTurn.output.parse(
        (
          await f.call('submitTurn', {
            requestId: randomUUID(),
            conversationId: room.id,
            mode: { kind: 'chat' },
            roomCli: {
              version: 2,
              hostId: host.hostId,
              stages: [
                { agent: 'codex', instruction: '出方案' },
                { agent: 'kimi', instruction: '执行' },
                { agent: 'agy', instruction: 'review' }
              ]
            },
            text: '@codex 出方案\n@kimi 执行\n@agy review'
          })
        ).body
      )
      const legacyHeads = await f.database.applicationPool.query(
        'SELECT turn_id FROM project_assistant.room_generation_heads WHERE turn_id=$1',
        [turn.id]
      )
      expect(legacyHeads.rows).toEqual([])
      const approved = await f.database.applicationPool.query(
        'SELECT room_cli_authorizer FROM project_assistant.generation_attempts WHERE id=$1',
        [turn.attempt.id]
      )
      expect(approved.rows[0]?.room_cli_authorizer).toBe(f.subject)
      const job = async () => (await (await post(host.endpoint, host.token, poll)).json()).job
      await expect.poll(job, { timeout: 20000 }).toMatchObject({ room: true })
      expect(
        (
          await (
            await post(other.endpoint, other.token, { ...poll, workerId: otherWorkerId })
          ).json()
        ).job
      ).toBeNull()
      const claim = await job()
      expect(await job()).toEqual(claim)
      const context = () =>
        post(API_PREFIX + '/room-cli/mcp', claim.contextToken, {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'get_task_context', arguments: {} }
        })
      const start = (token: string) => post(API_PREFIX + '/room-cli/start', token, {})
      expect((await (await start(claim.contextToken)).json()).stage).toEqual({
        agent: 'codex',
        instruction: '出方案'
      })
      expect(f.requests.some((request) => request.path.endsWith('/count_tokens'))).toBe(false)
      const bindings = await f.database.pool.query(
        'SELECT 1 FROM project_assistant.tencent_proxy_workspaces WHERE project_id=$1',
        [project.id]
      )
      expect(bindings.rowCount).toBe(0)
      const chat = OperationSchemas.createConversation.output.parse(
        (
          await f.call('createConversation', {
            projectId: project.id,
            title: 'Cloud chat',
            requestId: randomUUID()
          })
        ).body
      )
      const question = '使用 Codex 和 Kimi 有什么区别？'
      const implicit = await f.call('submitTurn', {
        conversationId: chat.id,
        requestId: randomUUID(),
        mode: { kind: 'chat' },
        text: question,
        roomCli: { version: 2, stages: [{ agent: 'codex', instruction: '和 Kimi 有什么区别？' }] }
      })
      expect(implicit.status).toBe(400)
      const cloudTurn = OperationSchemas.submitTurn.output.parse(
        (
          await f.call('submitTurn', {
            conversationId: chat.id,
            requestId: randomUUID(),
            mode: { kind: 'chat' },
            text: question
          })
        ).body
      )
      await expect
        .poll(
          async () =>
            OperationSchemas.getTurn.output.parse(
              (await f.call('getTurn', { turnId: cloudTurn.id })).body
            ).attempt.state.kind,
          { timeout: 15000 }
        )
        .toBe('completed')
      const receipt = await (await context()).json()
      expect(JSON.parse(receipt.result.content[0].text).index).toBe(0)
      expect(
        (
          await post(other.endpoint, other.token, {
            kind: 'room-result',
            workerId: otherWorkerId,
            runId: claim.runId,
            answer: 'foreign'
          })
        ).status
      ).toBe(404)
      const complete = {
        kind: 'room-result',
        workerId,
        runId: claim.runId,
        answer: 'First stage receipt'
      }
      expect((await post(host.endpoint, host.token, complete)).status).toBe(200)
      expect((await post(host.endpoint, host.token, complete)).status).toBe(200)
      const nextJob = async () => {
        const next = await job()
        return next?.runId !== claim.runId ? next : null
      }
      await expect.poll(nextJob, { timeout: 15000 }).toMatchObject({ roomProtocol: 2 })
      const second = await nextJob()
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
      expect((await start(second.contextToken)).ok).toBe(false)
      const retry = await f.call('retryTurn', {
        turnId: turn.id,
        expectedAttemptId: turn.attempt.id,
        requestId: randomUUID()
      })
      expect(retry.status).toBe(200)
      await expect.poll(job, { timeout: 15000 }).toMatchObject({ roomProtocol: 2 })
      const resumed = await job()
      const assignment = await (await start(resumed.contextToken)).json()
      expect(assignment).toMatchObject({
        index: 1,
        stage: { agent: 'kimi' },
        previousStages: ['### codex\n\nFirst stage receipt']
      })
      expect(
        (
          await post(host.endpoint, host.token, {
            kind: 'fail',
            workerId,
            runId: resumed.runId,
            evidence: 'x'.repeat(900)
          })
        ).status
      ).toBe(200)
      const state = async () =>
        OperationSchemas.getTurn.output.parse((await f.call('getTurn', { turnId: turn.id })).body)
          .attempt.state
      await expect
        .poll(state, { timeout: 15000 })
        .toMatchObject({ kind: 'failed', error: { message: 'x'.repeat(512) } })
      const stored = await f.database.pool.query(
        'SELECT phase,answer FROM project_assistant.room_cli_stages WHERE turn_id=$1 ORDER BY stage_index',
        [turn.id]
      )
      expect(stored.rows).toContainEqual({ phase: 'complete', answer: 'First stage receipt' })
      expect(stored.rows.filter((r) => r.phase === 'complete')).toHaveLength(1)

      await f.database.pool.query(
        "UPDATE project_assistant.execution_hosts SET room_stage_seen=now()-interval '1 hour' WHERE id=$1",
        [host.hostId]
      )
      await post(other.endpoint, other.token, { ...poll, workerId: otherWorkerId })
      const offline = OperationSchemas.submitTurn.output.parse(
        (
          await f.call('submitTurn', {
            requestId: randomUUID(),
            conversationId: room.id,
            mode: { kind: 'chat' },
            text: '@codex check',
            roomCli: {
              version: 2,
              hostId: host.hostId,
              stages: [{ agent: 'codex', instruction: 'check' }]
            }
          })
        ).body
      )
      await expect
        .poll(
          async () =>
            OperationSchemas.getTurn.output.parse(
              (await f.call('getTurn', { turnId: offline.id })).body
            ).attempt.state,
          { timeout: 15000 }
        )
        .toMatchObject({ kind: 'failed', error: { code: 'unsupported-capability' } })
      expect(
        (
          await (
            await post(other.endpoint, other.token, { ...poll, workerId: otherWorkerId })
          ).json()
        ).job
      ).toBeNull()
    } finally {
      await f.close()
    }
  },
  60000
)
