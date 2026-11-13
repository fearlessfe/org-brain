import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createMemoryCoreClient } from './memory-core-client.js'
import { MemoryWriteSchema } from '../ports/memory.js'
import { startMemoryCoreTestServer } from './memory-core-test-server.js'

const value = MemoryWriteSchema.parse({
  scope: {
    subject: '11111111-1111-4111-8111-111111111111',
    projectId: '22222222-2222-4222-8222-222222222222'
  },
  requestId: '33333333-3333-4333-8333-333333333333',
  generation: 1,
  record: {
    recordId: 'source',
    text: 'Use cobalt trains.',
    sources: [
      {
        subject: '11111111-1111-4111-8111-111111111111',
        projectId: '22222222-2222-4222-8222-222222222222',
        entryId: '44444444-4444-4444-8444-444444444444',
        contextVersion: 1,
        source: { kind: 'manual' }
      }
    ]
  }
})
const signal = () => new AbortController().signal

describe('MemoryCore semantic protocol boundary (HTTP fixture, not vector ranking)', () => {
  let server: Awaited<ReturnType<typeof startMemoryCoreTestServer>>
  beforeEach(async () => {
    server = await startMemoryCoreTestServer({ semanticProtocol: true })
  })
  afterEach(async () => {
    await server.close()
  })
  function client() {
    return createMemoryCoreClient({
      url: server.url,
      apiKey: 'fixture-key',
      serviceId: 'semantic-contract',
      recallMode: 'semantic',
      semanticProtocol: 'orca-semantic-v1'
    })
  }
  const write = () => ({ ...value, signal: signal() })
  const query = () => ({ scope: value.scope, text: 'cobalt', limit: 10, signal: signal() })
  function response(path: 'query' | 'add' | 'search', data: unknown) {
    server.failNext({
      path: `/v3/conversation/${path}`,
      kind: 'response',
      status: 200,
      body: { code: 0, data }
    })
  }

  it('requires proof for writes, lost-response reconciliation, and recall', async () => {
    const adapter = client()
    server.failNext({ path: '/v3/conversation/add', kind: 'disconnect' })
    expect(await adapter.write(write())).toEqual({ kind: 'unverifiable', reason: 'unavailable' })
    expect(await adapter.read({ kind: 'lookup', ...write() })).toEqual({
      kind: 'applied',
      recordIds: ['msg-1']
    })
    expect(await adapter.write(write())).toEqual({ kind: 'applied', recordIds: ['msg-1'] })
    expect(server.rows).toHaveLength(1)
    expect(await adapter.read({ kind: 'search', ...query() })).toEqual({
      kind: 'available',
      mode: 'semantic',
      records: [{ ...value.record, recordId: 'msg-1' }]
    })
    expect(server.calls.every((call) => call.body.orca_semantic_v1 === true)).toBe(true)
  })

  it('does not write to an older server that cannot prove indexing', async () => {
    response('query', { messages: [], total: 0 })
    expect(await client().write(write())).toMatchObject({ kind: 'unsupported' })
    expect(server.calls.map((call) => call.path)).toEqual(['/v3/conversation/query'])
  })

  it('does not turn an accepted ID into a successful semantic write', async () => {
    response('add', {
      accepted_ids: ['msg-1'],
      total_count: 1,
      orca_semantic_v1: { indexed_ids: [] }
    })
    expect(await client().write(write())).toEqual({ kind: 'unverifiable', reason: 'unavailable' })
  })

  it.each([{ ids: [] }, { ids: ['foreign'] }, { ids: ['msg-1', 'msg-1'] }])(
    'rejects unverified reconciliation: $ids',
    async ({ ids }) => {
      await client().write(write())
      response('query', { messages: server.rows, total: 1, orca_semantic_v1: { indexed_ids: ids } })
      expect(await client().read({ kind: 'lookup', ...write() })).not.toMatchObject({
        kind: 'applied'
      })
    }
  )

  it('requires completion proof even for an empty search', async () => {
    for (const status of [undefined, 'unsupported', 'unavailable']) {
      response('search', { messages: [], ...(status ? { orca_semantic_v1: { status } } : {}) })
      expect(await client().read({ kind: 'search', ...query() })).toEqual({
        kind: 'degraded',
        reason: status === 'unavailable' ? 'unavailable' : 'unsupported',
        records: []
      })
    }
    expect(await client().read({ kind: 'search', ...query() })).toEqual({
      kind: 'available',
      mode: 'semantic',
      records: []
    })
  })

  it('still rejects foreign sources when search completion is proved', async () => {
    await client().write(write())
    const foreign = {
      ...value,
      scope: { ...value.scope, projectId: '55555555-5555-4555-8555-555555555555' }
    }
    response('search', {
      messages: [
        {
          id: 'foreign',
          role: 'user',
          content: JSON.stringify({ format: 'orca-project-memory-v1', ...foreign })
        }
      ],
      orca_semantic_v1: { status: 'completed' }
    })
    expect(await client().read({ kind: 'search', ...query() })).toEqual({
      kind: 'degraded',
      reason: 'invalid-source',
      records: []
    })
  })
})
