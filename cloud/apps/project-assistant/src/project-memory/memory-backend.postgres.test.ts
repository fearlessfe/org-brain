import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createProjectAssistantBackend } from '../backend.js'
import { loadConfig } from '../config.js'
import { createMemoryRecall } from './memory-recall.js'
import { createMemorySync } from './memory-sync.js'
import { parseMemoryBackendConfiguration } from './memory-backend.js'
import { createGenerationDomain } from '../generation/generation-domain.js'
import { persistContextSnapshot } from '../project-context/context-snapshot-store.js'
import { startServer } from '../server.js'
import { API_PREFIX, CapabilitiesSchema } from '@orca-cloud/project-assistant-contract'
import {
  createContextDatabase,
  contextIdentity as identity,
  contextOk as ok,
  otherContextIdentity as stranger
} from '../../test-support/project-context-database.js'
import { createInProcessMemoryBackend } from '../../test-support/in-process-memory.js'

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'replaceable memory backend',
  () => {
    let db: Awaited<ReturnType<typeof createContextDatabase>>
    beforeAll(async () => {
      db = await createContextDatabase()
    })
    afterAll(async () => {
      await db?.close()
    })
    const signal = () => new AbortController().signal

    it('injects a backend without provider credentials and uses its capabilities, indexing and recall', async () => {
      const { backend: memory } = createInProcessMemoryBackend()
      const config = loadConfig({
        PROJECT_ASSISTANT_DATABASE_URL: db.runtimeUrl,
        PROJECT_ASSISTANT_AUTH_ISSUER: identity.issuer,
        PROJECT_ASSISTANT_AUTH_AUDIENCE: 'authenticated',
        PROJECT_ASSISTANT_AUTH_JWT_SECRET: 'test-signing-secret-that-is-at-least-32-characters'
      }).backend
      if (config.kind !== 'enabled') {
        throw new Error('Missing backend configuration')
      }
      expect(config.memory.kind).toBe('disabled')
      const service = await startServer(
        { host: '127.0.0.1', port: 0, backend: config },
        { memoryBackend: memory }
      )
      try {
        const address = service.server.address()
        if (!address || typeof address === 'string') {
          throw new Error('Missing server address')
        }
        const response = await fetch(`http://127.0.0.1:${address.port}${API_PREFIX}/capabilities`)
        const capabilities = CapabilitiesSchema.parse(await response.json())
        expect(capabilities.memory).toEqual(memory.capabilities.memory)
        expect(capabilities.semanticRecall).toEqual(memory.capabilities.semanticRecall)
      } finally {
        await service.stop()
      }
      const backend = createProjectAssistantBackend({
        pool: db.applicationPool,
        config,
        memoryBackend: memory
      })
      expect(backend.capabilities.memory).toEqual(memory.capabilities.memory)
      expect(backend.capabilities.semanticRecall).toEqual(memory.capabilities.semanticRecall)
      expect(backend.workers.some((worker) => worker.name === 'memory')).toBe(true)
      const project = ok(
        await backend.domain.createProject({
          identity,
          input: { requestId: randomUUID(), name: 'Replacement backend' }
        })
      )
      const context = ok(
        await backend.context.patchContext({
          identity,
          input: {
            projectId: project.id,
            expectedVersion: 0,
            requestId: randomUUID(),
            patch: [
              { kind: 'add', category: 'constraint', text: 'Web only', source: { kind: 'manual' } }
            ]
          }
        })
      )
      if (!backend.sync) {
        throw new Error('Missing memory synchronization')
      }
      expect(
        ok(await backend.sync.syncProject({ identity, projectId: project.id, signal: signal() }))
      ).toMatchObject({ status: { kind: 'synced' } })
      expect(
        ok(await backend.context.getMemoryStatus({ identity, input: { projectId: project.id } }))
      ).toMatchObject({ kind: 'synced' })
      const recall = createMemoryRecall({ pool: db.applicationPool, memory: memory.port })
      const input = { identity, projectId: project.id, text: 'Web', limit: 10, signal: signal() }
      expect(ok(await recall.query(input))).toMatchObject({
        kind: 'available',
        records: [{ text: 'Web only' }]
      })
      expect(ok(await recall.query({ ...input, text: 'x'.repeat(3000) }))).toMatchObject({
        kind: 'available',
        records: []
      })
      expect(await recall.query({ ...input, identity: stranger })).toMatchObject({ kind: 'error' })
      const entry = context.entries[0]
      if (!entry) {
        throw new Error('Missing context entry')
      }
      ok(
        await backend.context.patchContext({
          identity,
          input: {
            projectId: project.id,
            expectedVersion: context.version,
            requestId: randomUUID(),
            patch: [{ kind: 'remove', entryId: entry.id, source: { kind: 'manual' } }]
          }
        })
      )
      await db.pool.query(
        'UPDATE project_assistant.memory_bindings SET next_attempt_at=clock_timestamp() WHERE project_id=$1',
        [project.id]
      )
      expect(
        ok(await backend.sync.syncProject({ identity, projectId: project.id, signal: signal() }))
      ).toMatchObject({ status: { kind: 'synced' } })
      expect(ok(await recall.query(input))).toMatchObject({ kind: 'available', records: [] })
    })

    it('recovers a lost response and splits discussion for another backend without changing business code', async () => {
      const memory = createInProcessMemoryBackend()
      const sync = createMemorySync({
        pool: db.applicationPool,
        memory: memory.backend.port,
        fitsWrite: memory.backend.fitsWrite,
        config: { retryDelayMs: 0, recheckDelayMs: 0 }
      })
      const fixture = await db.turn()
      const generation = createGenerationDomain({
        pool: db.applicationPool,
        hooks: {
          persistSnapshot: async ({ client, snapshot }) => {
            await persistContextSnapshot({ client, identity, snapshot })
          }
        }
      })
      const claim = ok(
        await generation.claim({
          identity,
          turnId: fixture.turnId,
          workerId: 'replacement-test',
          leaseMs: 60000
        })
      )
      const snapshot = await db.snapshot(fixture)
      ok(await generation.commit({ claim, change: { kind: 'snapshot', snapshot } }))
      const text = 'Alternative backend 😀 '.repeat(20)
      ok(
        await generation.commit({
          claim,
          change: {
            kind: 'checkpoint',
            event: {
              kind: 'checkpoint',
              text,
              state: { kind: 'streaming', snapshotId: snapshot.id, checkpoint: 0 }
            }
          }
        })
      )
      ok(
        await generation.commit({
          claim,
          change: {
            kind: 'complete',
            text,
            usage: { inputTokens: 10, outputTokens: 10 },
            plan: null
          }
        })
      )
      memory.loseNextWriteResponse()
      const input = { identity, projectId: fixture.project.id, signal: signal() }
      expect(ok(await sync.syncProject(input))).toMatchObject({ status: { kind: 'degraded' } })
      const count = memory.rows.size
      expect(count).toBeGreaterThan(2)
      expect(ok(await sync.syncProject(input))).toMatchObject({ status: { kind: 'synced' } })
      expect(memory.rows.size).toBe(count)
      const quotes = [...memory.rows.values()]
        .map(({ write }) => write.record)
        .filter((record) =>
          record.sources.some((source) => 'kind' in source && source.author.kind === 'assistant')
        )
        .sort((a, b) => {
          const left = a.sources[0],
            right = b.sources[0]
          return left && right && 'kind' in left && 'kind' in right ? left.start - right.start : 0
        })
      expect(quotes.map((record) => record.text).join('')).toBe(text)
      expect(quotes.every((record) => record.text.length <= 64 && record.text.isWellFormed())).toBe(
        true
      )
      const recall = createMemoryRecall({ pool: db.applicationPool, memory: memory.backend.port })
      const recalled = ok(await recall.query({ ...input, text: 'Alternative', limit: 100 }))
      expect(recalled).toMatchObject({ kind: 'available', mode: 'keyword' })
      expect(recalled.records.length).toBeGreaterThan(0)
    })

    it('uses the injected backend instead of configured provider capability flags', () => {
      const { backend: memory } = createInProcessMemoryBackend()
      const config = loadConfig({
        PROJECT_ASSISTANT_DATABASE_URL: db.runtimeUrl,
        PROJECT_ASSISTANT_AUTH_ISSUER: identity.issuer,
        PROJECT_ASSISTANT_AUTH_AUDIENCE: 'authenticated',
        PROJECT_ASSISTANT_AUTH_JWT_SECRET: 'test-signing-secret-that-is-at-least-32-characters'
      }).backend
      if (config.kind !== 'enabled') {
        throw new Error('Missing backend configuration')
      }
      const backend = createProjectAssistantBackend({
        pool: db.applicationPool,
        memoryBackend: memory,
        config: {
          ...config,
          memory: {
            kind: 'enabled',
            ...parseMemoryBackendConfiguration({
              PROJECT_ASSISTANT_MEMORY_URL: 'https://unused-memory.invalid',
              PROJECT_ASSISTANT_MEMORY_API_KEY: 'unused-key',
              PROJECT_ASSISTANT_MEMORY_SERVICE_ID: 'unused-service',
              PROJECT_ASSISTANT_MEMORY_RECALL_MODE: 'semantic',
              PROJECT_ASSISTANT_MEMORY_SEMANTIC_PROTOCOL: 'orca-semantic-v1'
            })
          }
        }
      })
      expect(backend.capabilities.memory).toEqual(memory.capabilities.memory)
      expect(backend.capabilities.semanticRecall).toEqual(memory.capabilities.semanticRecall)
    })
  }
)
