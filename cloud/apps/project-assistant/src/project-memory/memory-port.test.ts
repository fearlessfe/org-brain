import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MemoryWriteSchema, MemoryScopeSchema } from '../ports/memory.js'
import { createMemoryBackend, parseMemoryBackendConfiguration } from './memory-backend.js'
import { startMemoryCoreTestServer } from './memory-core-test-server.js'
import { createInProcessMemoryBackend } from '../../test-support/in-process-memory.js'

async function createFixture(provider: 'MemoryCore' | 'in-process') {
  if (provider === 'in-process') {
    const memory = createInProcessMemoryBackend()
    return { ...memory, loseResponse: memory.loseNextWriteResponse, close: async () => {} }
  }
  const server = await startMemoryCoreTestServer()
  const backend = createMemoryBackend(
    parseMemoryBackendConfiguration({
      PROJECT_ASSISTANT_MEMORY_PROVIDER: 'memory-core',
      PROJECT_ASSISTANT_MEMORY_URL: server.url,
      PROJECT_ASSISTANT_MEMORY_API_KEY: 'fixture-key',
      PROJECT_ASSISTANT_MEMORY_SERVICE_ID: 'port-contract',
      PROJECT_ASSISTANT_MEMORY_RECALL_MODE: 'keyword'
    })
  )
  return {
    backend,
    loseResponse: () => server.failNext({ path: '/v3/conversation/add', kind: 'disconnect' }),
    close: server.close
  }
}

describe.each(['MemoryCore', 'in-process'] as const)('%s memory port contract', (provider) => {
  let fixture: Awaited<ReturnType<typeof createFixture>>
  beforeEach(async () => {
    fixture = await createFixture(provider)
  })
  afterEach(async () => {
    await fixture?.close()
  })
  const signal = () => new AbortController().signal
  const scope = MemoryScopeSchema.parse({ subject: randomUUID(), projectId: randomUUID() })
  const value = MemoryWriteSchema.parse({
    scope,
    requestId: randomUUID(),
    generation: 1,
    record: {
      recordId: 'logical-record',
      text: 'Use cobalt trains.',
      sources: [
        {
          ...scope,
          entryId: randomUUID(),
          contextVersion: 1,
          source: { kind: 'manual' }
        }
      ]
    }
  })

  it('writes once, reads original sources, and deletes within its scope', async () => {
    const { port } = fixture.backend
    const written = await port.write({ ...value, signal: signal() })
    expect(written.kind).toBe('applied')
    if (written.kind !== 'applied') {
      throw new Error('Write failed')
    }
    expect(await port.write({ ...value, signal: signal() })).toEqual(written)
    expect(await port.read({ kind: 'lookup', ...value, signal: signal() })).toEqual(written)
    const search = {
      kind: 'search' as const,
      scope: value.scope,
      text: 'cobalt',
      limit: 10,
      signal: signal()
    }
    expect(await port.read(search)).toEqual({
      kind: 'available',
      mode: 'keyword',
      records: [
        {
          ...value.record,
          recordId: written.recordIds[0]
        }
      ]
    })
    expect(
      await port.read({
        ...search,
        scope: MemoryScopeSchema.parse({ ...scope, projectId: randomUUID() })
      })
    ).toMatchObject({ kind: 'available', records: [] })
    expect(
      await port.delete({
        scope: value.scope,
        requestId: value.requestId,
        generation: value.generation,
        sources: value.record.sources,
        recordIds: written.recordIds,
        signal: signal()
      })
    ).toEqual(written)
    expect(await port.read(search)).toMatchObject({ kind: 'available', records: [] })
    expect(await port.read({ kind: 'lookup', ...value, signal: signal() })).toEqual({
      kind: 'not-observed'
    })
  })

  it('reconciles a lost response without another write and rejects conflicting replay', async () => {
    const { port } = fixture.backend
    fixture.loseResponse()
    expect(await port.write({ ...value, signal: signal() })).toEqual({
      kind: 'unverifiable',
      reason: 'unavailable'
    })
    const observed = await port.read({ kind: 'lookup', ...value, signal: signal() })
    expect(observed).toMatchObject({ kind: 'applied', recordIds: [expect.any(String)] })
    expect(await port.write({ ...value, signal: signal() })).toEqual(observed)
    expect(
      await port.write({
        ...value,
        record: { ...value.record, text: 'Different decision' },
        signal: signal()
      })
    ).toEqual({ kind: 'rejected', reason: 'invalid-source' })
  })

  it('rejects foreign sources and cancellation', async () => {
    const { port } = fixture.backend
    const foreign = MemoryWriteSchema.parse({
      ...value,
      scope: { ...value.scope, projectId: randomUUID() }
    })
    expect(await port.write({ ...foreign, signal: signal() })).toEqual({
      kind: 'rejected',
      reason: 'invalid-source'
    })
    const controller = new AbortController()
    controller.abort()
    const outcome = await port.write({ ...value, signal: controller.signal }).catch(() => undefined)
    expect(outcome?.kind).not.toBe('applied')
    expect(await port.read({ kind: 'lookup', ...value, signal: signal() })).toEqual({
      kind: 'not-observed'
    })
  })
})
