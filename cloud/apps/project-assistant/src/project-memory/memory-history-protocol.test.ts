import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startMemoryCoreTestServer } from './memory-core-test-server.js'
import { createMemoryCoreClient } from './memory-core-client.js'
import { MemoryWriteSchema } from '../ports/memory.js'

const value = MemoryWriteSchema.parse({
  scope: {
    subject: '11111111-1111-4111-8111-111111111111',
    projectId: '22222222-2222-4222-8222-222222222222'
  },
  requestId: '33333333-3333-4333-8333-333333333333',
  generation: 0,
  record: {
    recordId: 'source',
    text: 'Historical discussion',
    sources: [
      {
        kind: 'discussion',
        subject: '11111111-1111-4111-8111-111111111111',
        projectId: '22222222-2222-4222-8222-222222222222',
        contextVersion: 0,
        conversationId: '44444444-4444-4444-8444-444444444444',
        turnId: '55555555-5555-4555-8555-555555555555',
        attemptId: '66666666-6666-4666-8666-666666666666',
        messageId: '77777777-7777-4777-8777-777777777777',
        author: { kind: 'user', subject: '11111111-1111-4111-8111-111111111111' },
        start: 0,
        end: 21
      }
    ]
  }
})

describe('isolated history cleanup protocol', () => {
  it('sends negotiated history and semantic flags through deletion and confirms absence', async () => {
    const server = await startMemoryCoreTestServer({
      semanticProtocol: true,
      historyProtocol: true
    })
    try {
      const client = createMemoryCoreClient(
        {
          url: server.url,
          apiKey: 'fixture-key',
          serviceId: 'history-cleanup',
          recallMode: 'semantic',
          semanticProtocol: 'orca-semantic-v1',
          historyProtocol: 'orca-history-v1'
        },
        'history'
      )
      const signal = new AbortController().signal
      const added = await client.write({ ...value, signal })
      expect(added.kind).toBe('applied')
      if (added.kind !== 'applied') throw new Error('Missing history write')
      expect(await client.read({ kind: 'lookup', ...value, signal })).toEqual(added)
      expect(
        await client.delete({
          scope: value.scope,
          requestId: value.requestId,
          generation: value.generation,
          sources: value.record.sources,
          recordIds: added.recordIds,
          signal
        })
      ).toEqual(added)
      expect(await client.read({ kind: 'lookup', ...value, signal })).toEqual({
        kind: 'not-observed'
      })
      expect(server.rows).toHaveLength(0)
      expect(server.historyRows).toHaveLength(0)
      expect(server.calls.some((call) => call.path.endsWith('/delete'))).toBe(true)
      expect(
        server.calls.every(
          (call) => call.body.orca_history_v1 === true && call.body.orca_semantic_v1 === true
        )
      ).toBe(true)
    } finally {
      await server.close()
    }
  })
})
describe('history capability negotiation with older peers', () => {
  let server: Awaited<ReturnType<typeof startMemoryCoreTestServer>>
  beforeEach(async () => {
    server = await startMemoryCoreTestServer({ semanticProtocol: true })
  })
  afterEach(async () => {
    await server.close()
  })
  it('never falls back to legacy add/query/search when the isolated capability is missing', async () => {
    const client = createMemoryCoreClient(
      {
        url: server.url,
        apiKey: 'fixture-key',
        serviceId: 'mixed',
        semanticProtocol: 'orca-semantic-v1',
        historyProtocol: 'orca-history-v1'
      },
      'history'
    )
    expect(await client.write({ ...value, signal: new AbortController().signal })).toMatchObject({
      kind: 'unsupported'
    })
    expect(
      await client.read({
        kind: 'search',
        scope: value.scope,
        text: 'history',
        limit: 10,
        signal: new AbortController().signal
      })
    ).toMatchObject({ kind: 'degraded', reason: 'unsupported' })
    expect(server.rows).toHaveLength(0)
    expect(server.calls).toHaveLength(0)
  })
})
