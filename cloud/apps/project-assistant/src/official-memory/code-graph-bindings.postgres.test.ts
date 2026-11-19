import { expect, it } from 'vitest'
import { z } from 'zod'
import { identity, generationFixture, ok } from '../../test-support/generation-database.js'
import { createOfficialMemoryHttpFixture } from '../../test-support/official-memory-http-fixture.js'
import { officialConfig } from './official-fixture.test-support.js'
import { codeGraphSession, processCodeGraphBinding } from './code-graph-bindings.js'
import { createCodeGraphPanel } from './code-graph-panel.js'
import { createOfficialServiceClient } from './service-client.js'
import { ensureTencentBinding } from './workspace-identity.js'
import { createCodeGraphTools } from './code-graph-tools.js'
import { createMastraModelPort } from '../conversation-agent/mastra-model.js'
import {
  configuration,
  conversation,
  snapshot,
  captureTransport,
  modelEvents,
  modelToolEvents,
  streamResponse
} from '../conversation-agent/model-fixture.test-support.js'

it.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'queues a chat tool request, resumes indexing, assigns once and checks membership on every code query',
  async () => {
    const fixture = await generationFixture()
    const memory = await createOfficialMemoryHttpFixture()
    try {
      const { turn, conversation: room } = await fixture.queued()
      const claim = ok(
        await fixture.domain.claim({
          identity,
          turnId: turn.id,
          workerId: 'repository',
          leaseMs: 120000
        })
      )
      const pool = fixture.database.applicationPool
      const signal = new AbortController().signal
      const config = { ...officialConfig, coreUrl: memory.url }
      const services = createOfficialServiceClient(config)
      const binding = await ensureTencentBinding({
        pool,
        config,
        services,
        claim,
        conversationId: room.id,
        signal
      })
      const repository = { repositoryUrl: 'https://git.example.org/orca.git', branch: 'main' }
      let status = 'processing'
      let assigned = false
      const calls: string[] = []
      const options = {
        pool,
        config,
        services,
        url: 'http://hub:8125',
        signal,
        transport: async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
          const action = new URL(String(url)).pathname.replace('/api/v1/knowledge/', '')
          calls.push(action)
          const body = z.record(z.unknown()).parse(JSON.parse(String(init?.body)))
          expect(new Headers(init?.headers).get('x-tdai-user-key')).toBe(binding.userKey)
          const graph = {
            code_graph_id: 'cg-one',
            team_id: binding.teamId,
            repo_url: repository.repositoryUrl,
            branch: 'main',
            status
          }
          let data: unknown
          if (action === 'code-graph/create') {
            expect(body).toEqual({
              team_id: binding.teamId,
              repo_url: repository.repositoryUrl,
              branch: 'main'
            })
            data = graph
          } else if (action === 'code-graph/get') data = graph
          else if (action === 'agent-fixed')
            data = {
              items: assigned
                ? [
                    {
                      knowledge_id: 'cg-one',
                      agent_id: binding.agentId,
                      asset_type: 'code_graph',
                      name: 'orca'
                    }
                  ]
                : []
            }
          else if (action === 'code-graph/sync') {
            status = 'processing'
            data = { status }
          } else if (action === 'code-graph/register-meta') data = { registered: true }
          else if (action === 'allocate') {
            expect(body).toEqual({
              knowledge_id: 'cg-one',
              agent_id: binding.agentId,
              team_id: binding.teamId
            })
            assigned = true
            data = { allocated: true }
          } else if (action === 'code-graph/explore')
            data = { text: 'source/file.ts:22', isError: false }
          else throw new Error('unexpected request')
          return Response.json({ code: 0, data })
        }
      }
      const session = codeGraphSession(
        pool,
        claim,
        createCodeGraphPanel({ ...options, ...binding })
      )
      let index = 0
      const capture = captureTransport(() =>
        streamResponse(
          index++ === 0
            ? modelToolEvents('orca_connect_repository', repository)
            : modelEvents('Queued.')
        )
      )
      const port = createMastraModelPort({
        conversation,
        configuration,
        transport: capture.transport,
        repositoryTools: (signal) => createCodeGraphTools(session, signal)
      })
      const events = []
      for await (const event of port.stream({ snapshot: snapshot(), signal })) events.push(event)
      expect(events.at(-1)).toMatchObject({ kind: 'finished', reason: 'complete' })
      expect(JSON.stringify(capture.requests[1]?.body)).toContain('queued')
      await session.bind(repository)
      expect((await session.list()).requests).toHaveLength(1)
      await processCodeGraphBinding(options)
      expect((await session.list()).requests[0]?.state).toBe('indexing')
      status = 'ready'
      await pool.query('UPDATE project_assistant.code_graph_bindings SET next_check=now()')
      await Promise.all([processCodeGraphBinding(options), processCodeGraphBinding(options)])
      expect(calls.filter((call) => call === 'allocate')).toHaveLength(1)
      expect((await session.list()).requests).toHaveLength(0)
      expect(await session.explore('cg-foreign', 'symbol')).toEqual({ status: 'not-assigned' })
      expect(await session.explore('cg-one', 'symbol')).toMatchObject({ text: 'source/file.ts:22' })
      assigned = false
      expect(await session.explore('cg-one', 'symbol')).toEqual({ status: 'not-assigned' })
      expect(calls.filter((call) => call === 'code-graph/explore')).toHaveLength(1)
      status = 'processing'
      await session.bind(repository)
      await processCodeGraphBinding(options)
      status = 'failed'
      await pool.query('UPDATE project_assistant.code_graph_bindings SET next_check=now()')
      await processCodeGraphBinding(options)
      expect((await session.list()).requests[0]).toMatchObject({
        state: 'failed',
        failure: 'repository-index-failed'
      })
      await session.bind(repository)
      await processCodeGraphBinding(options)
      expect(calls.filter((call) => call === 'code-graph/sync')).toHaveLength(1)
      expect((await session.list()).requests[0]?.state).toBe('indexing')
    } finally {
      await memory.close()
      await fixture.close()
    }
  }
)
