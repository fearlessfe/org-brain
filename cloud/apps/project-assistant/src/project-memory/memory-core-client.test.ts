import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createMemoryCoreClient } from './memory-core-client.js'
import { MemoryWriteSchema } from '../ports/memory.js'
import { startMemoryCoreTestServer } from './memory-core-test-server.js'
import { DiscussionMessageSchema, discussionMemoryRecords } from './discussion-memory-records.js'

const value = MemoryWriteSchema.parse({
  scope: {
    subject: '11111111-1111-4111-8111-111111111111',
    projectId: '22222222-2222-4222-8222-222222222222'
  },
  requestId: '33333333-3333-4333-8333-333333333333',
  generation: 2,
  record: {
    recordId: 'context-entry',
    text: 'The milestone uses cobalt trains.',
    sources: [
      {
        subject: '11111111-1111-4111-8111-111111111111',
        projectId: '22222222-2222-4222-8222-222222222222',
        entryId: '44444444-4444-4444-8444-444444444444',
        contextVersion: 7,
        source: { kind: 'manual' }
      }
    ]
  }
})
const signal = () => new AbortController().signal

describe('MemoryCore HTTP adapter', () => {
  let server: Awaited<ReturnType<typeof startMemoryCoreTestServer>>
  beforeEach(async () => {
    server = await startMemoryCoreTestServer()
  })
  afterEach(async () => {
    await server.close()
  })
  function client(options: Partial<Parameters<typeof createMemoryCoreClient>[0]> = {}) {
    return createMemoryCoreClient({
      url: server.url,
      apiKey: 'fixture-key',
      serviceId: 'p04-test',
      recallMode: 'keyword',
      ...options
    })
  }
  function write() {
    return { ...value, signal: signal() }
  }
  function query() {
    return { scope: value.scope, text: 'cobalt', limit: 10, signal: signal() }
  }
  function deletion(ids: string[]) {
    return {
      scope: value.scope,
      requestId: value.requestId,
      generation: 3,
      sources: value.record.sources,
      recordIds: ids,
      signal: signal()
    }
  }

  it('fits escaped discussion quotations to its wire limit without losing text', async () => {
    const adapter = client()
    const message = DiscussionMessageSchema.parse({
      attemptId: randomUUID(),
      messageId: randomUUID(),
      conversationId: randomUUID(),
      turnId: randomUUID(),
      text: '\u0001\\"\n😀'.repeat(2000),
      author: { kind: 'assistant', assistantId: 'project-assistant' }
    })
    const records = discussionMemoryRecords({
      scope: value.scope,
      version: 1,
      message,
      fitsWrite: adapter.fitsWrite
    })
    expect(records.length).toBeGreaterThan(1)
    expect(records.map((record) => record.text).join('')).toBe(message.text)
    for (const record of records) {
      const write = MemoryWriteSchema.parse({
        scope: value.scope,
        requestId: record.recordId,
        generation: 1,
        record
      })
      expect(record.text.isWellFormed()).toBe(true)
      expect((await adapter.write({ ...write, signal: signal() })).kind).toBe('applied')
    }
    expect(server.rows).toHaveLength(records.length)
    expect(server.rows.every((row) => row.content.length <= 8192)).toBe(true)
  })

  it('round-trips validated sources and versions across sessions through keyword search', async () => {
    const adapter = client()
    expect(await adapter.write(write())).toEqual({ kind: 'applied', recordIds: ['msg-1'] })
    expect(await adapter.read({ kind: 'search', ...query() })).toEqual({
      kind: 'available',
      mode: 'keyword',
      records: [{ ...value.record, recordId: 'msg-1' }]
    })
    expect(server.calls.at(-1)?.body.session_id).toBeUndefined()
    expect(await adapter.health(signal())).toMatchObject({ stores: { embeddingService: false } })
  })

  it('defaults to explicit semantic degradation without pretending keyword search is semantic', async () => {
    const adapter = createMemoryCoreClient({
      url: server.url,
      apiKey: 'fixture-key',
      serviceId: 'p04-test'
    })
    expect(await adapter.read({ kind: 'search', ...query() })).toEqual({
      kind: 'degraded',
      reason: 'unsupported',
      records: []
    })
    expect(await adapter.write(write())).toMatchObject({ kind: 'unsupported' })
    expect(server.calls).toHaveLength(0)
  })

  it('reconciles serial identical requests and rejects a changed payload under the same request', async () => {
    const adapter = client()
    await adapter.write(write())
    expect(await adapter.write(write())).toEqual({ kind: 'applied', recordIds: ['msg-1'] })
    expect(
      await adapter.write({ ...write(), record: { ...value.record, text: 'Changed decision' } })
    ).toEqual({ kind: 'rejected', reason: 'invalid-source' })
    expect(server.rows).toHaveLength(1)
  })

  it('reports a lost write response as unverifiable and reconciles the committed record', async () => {
    const adapter = client()
    server.failNext({ path: '/v3/conversation/add', kind: 'disconnect' })
    expect(await adapter.write(write())).toEqual({ kind: 'unverifiable', reason: 'unavailable' })
    expect(await adapter.read({ kind: 'lookup', ...write() })).toEqual({
      kind: 'applied',
      recordIds: ['msg-1']
    })
    expect(await adapter.write(write())).toEqual({ kind: 'applied', recordIds: ['msg-1'] })
    expect(server.rows).toHaveLength(1)
  })

  it('keeps timeout uncertain after the remote commit and never retries automatically', async () => {
    const adapter = client({ timeoutMs: 20 })
    server.failNext({ path: '/v3/conversation/add', kind: 'delay' })
    expect(await adapter.write(write())).toEqual({ kind: 'unverifiable', reason: 'timeout' })
    expect(await adapter.read({ kind: 'lookup', ...write() })).toEqual({
      kind: 'applied',
      recordIds: ['msg-1']
    })
    expect(server.calls.filter((call) => call.path.endsWith('/add'))).toHaveLength(1)
  })

  it('rejects wrong credentials and never exposes remote response text', async () => {
    const adapter = client({ apiKey: 'wrong-key' })
    expect(await adapter.write(write())).toEqual({ kind: 'rejected', reason: 'unauthenticated' })
    expect(await adapter.read({ kind: 'search', ...query() })).toEqual({
      kind: 'degraded',
      reason: 'unavailable',
      records: []
    })
    server.failNext({
      path: '/v3/conversation/query',
      kind: 'response',
      status: 503,
      body: { message: 'SECRET' }
    })
    expect(JSON.stringify(await client().write(write()))).not.toContain('SECRET')
  })

  it('rejects cross-project sources before any network call', async () => {
    const changed = MemoryWriteSchema.parse({
      ...value,
      scope: { ...value.scope, projectId: '55555555-5555-4555-8555-555555555555' }
    })
    expect(await client().write({ ...changed, signal: signal() })).toEqual({
      kind: 'rejected',
      reason: 'invalid-source'
    })
    expect(server.calls).toHaveLength(0)
  })

  it('fails the entire recall when an upstream item has unverifiable provenance', async () => {
    await client().write(write())
    server.failNext({
      path: '/v3/conversation/search',
      kind: 'response',
      status: 200,
      body: {
        code: 0,
        data: {
          messages: [
            { id: 'msg-foreign', role: 'user', content: 'cobalt without a source envelope' }
          ]
        }
      }
    })
    expect(await client().read({ kind: 'search', ...query() })).toEqual({
      kind: 'degraded',
      reason: 'invalid-source',
      records: []
    })
  })

  it('deletes verified records using their original write session', async () => {
    await client().write(write())
    expect(await client().delete(deletion(['msg-1']))).toEqual({
      kind: 'applied',
      recordIds: ['msg-1']
    })
    expect(server.calls.at(-1)?.body.session_id).toBe(`orca-memory:${value.requestId}:2`)
    expect(await client().read({ kind: 'search', ...query() })).toEqual({
      kind: 'available',
      mode: 'keyword',
      records: []
    })
  })

  it('verifies every delete target before deleting any and rejects stale generations', async () => {
    await client().write(write())
    expect(await client().delete(deletion(['msg-1', 'foreign-id']))).toEqual({
      kind: 'rejected',
      reason: 'invalid-source'
    })
    expect(await client().delete({ ...deletion(['msg-1']), generation: 1 })).toEqual({
      kind: 'rejected',
      reason: 'invalid-source'
    })
    expect(server.calls.some((call) => call.path.endsWith('/delete'))).toBe(false)
    expect(server.rows).toHaveLength(1)
  })

  it('bounds delete scans and does not truncate or silently delete unverified targets', async () => {
    await client().write(write())
    const second = MemoryWriteSchema.parse({
      ...value,
      requestId: '66666666-6666-4666-8666-666666666666'
    })
    await client().write({ ...second, signal: signal() })
    expect((await client({ maxScanRecords: 1 }).delete(deletion(['msg-1']))).kind).toBe(
      'unsupported'
    )
    expect(server.calls.some((call) => call.path.endsWith('/delete'))).toBe(false)
  })

  it('rejects oversize records without truncation and invalid transport configuration without secret leakage', async () => {
    expect(
      (await client().write({ ...write(), record: { ...value.record, text: 'x'.repeat(8192) } }))
        .kind
    ).toBe('unsupported')
    expect(server.calls).toHaveLength(0)
    expect(() => client({ url: 'http://remote.invalid', apiKey: 'SECRET' })).toThrow(
      'Invalid MemoryCore configuration'
    )
    expect(() => client({ url: 'https://user:SECRET@remote.invalid' })).not.toThrow('SECRET')
  })

  it('reports uncertain partial deletion and refuses a false successful delete count', async () => {
    await client().write(write())
    server.failNext({
      path: '/v3/conversation/delete',
      kind: 'response',
      status: 200,
      body: { code: 0, data: { deleted_count: 0 } }
    })
    expect(await client().delete(deletion(['msg-1']))).toEqual({
      kind: 'unverifiable',
      reason: 'unavailable'
    })
  })
  it('rejects mismatched wire scope even when a returned content envelope looks valid', async () => {
    await client().write(write())
    const row = server.rows[0]
    if (!row) throw new Error('Expected stored fixture')
    server.failNext({
      path: '/v3/conversation/search',
      kind: 'response',
      status: 200,
      body: { code: 0, data: { messages: [{ ...row, team_id: 'foreign-project' }] } }
    })
    expect(await client().read({ kind: 'search', ...query() })).toEqual({
      kind: 'degraded',
      reason: 'invalid-source',
      records: []
    })
  })

  it('reconciles every upstream duplicate without claiming atomic deduplication', async () => {
    await client().write(write())
    const row = server.rows[0]
    if (!row) throw new Error('Expected stored fixture')
    server.rows.push({ ...row, id: 'msg-concurrent-duplicate' })
    expect(await client().read({ kind: 'lookup', ...write() })).toEqual({
      kind: 'applied',
      recordIds: ['msg-1', 'msg-concurrent-duplicate']
    })
    expect(await client().delete(deletion(['msg-1', 'msg-concurrent-duplicate']))).toEqual({
      kind: 'applied',
      recordIds: ['msg-1', 'msg-concurrent-duplicate']
    })
    expect(server.rows).toHaveLength(0)
  })

  it('rejects cross-project deletion before sending a destructive request', async () => {
    await client().write(write())
    const changedProject = '55555555-5555-4555-8555-555555555555'
    const changed = MemoryWriteSchema.parse({
      ...value,
      scope: { ...value.scope, projectId: changedProject },
      record: {
        ...value.record,
        sources: value.record.sources.map((source) => ({ ...source, projectId: changedProject }))
      }
    })
    expect(
      await client().delete({
        ...deletion(['msg-1']),
        scope: changed.scope,
        sources: changed.record.sources
      })
    ).toEqual({ kind: 'rejected', reason: 'invalid-source' })
    expect(server.calls.some((call) => call.path.endsWith('/delete'))).toBe(false)
    expect(server.rows).toHaveLength(1)
  })

  it('rejects unknown envelope fields and malformed pages without preserving any recalled item', async () => {
    await client().write(write())
    const row = server.rows[0]
    if (!row) throw new Error('Expected stored fixture')
    row.content = JSON.stringify({ ...JSON.parse(row.content), unverified: true })
    expect(await client().read({ kind: 'search', ...query() })).toEqual({
      kind: 'degraded',
      reason: 'invalid-source',
      records: []
    })
    expect(await client().delete(deletion(['msg-1']))).toEqual({
      kind: 'rejected',
      reason: 'invalid-source'
    })
    expect(server.calls.some((call) => call.path.endsWith('/delete'))).toBe(false)
  })
})
