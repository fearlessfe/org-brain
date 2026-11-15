import type { MemoryRecall } from '@orca-cloud/project-assistant-contract'
import {
  MemoryWriteSchema,
  type MemoryMutationResult,
  type MemoryPort,
  type MemoryBackend,
  type MemoryWrite
} from '../ports/memory.js'
import {
  MemoryCoreAddedSchema,
  MemoryCoreConfigSchema,
  MemoryCoreDeletedSchema,
  MemoryCoreHealthSchema,
  MemoryCoreSearchSchema,
  MemoryDeleteSchema,
  MemoryEnvelopeSchema,
  MemoryCoreQuerySchema,
  memoryCoreScope,
  memoryCoreSession,
  sourceBelongsToScope,
  type MemoryCoreConfig
} from './memory-core-contract.js'
import { createMemoryCoreHttp, MemoryCoreFailure } from './memory-core-http.js'
import { decodeMemoryRecord, readMemoryInventory } from './memory-core-records.js'
import { requireIndexedRecords } from './memory-core-semantic-proof.js'

function mutationFailure(error: unknown): MemoryMutationResult {
  if (error instanceof MemoryCoreFailure) {
    if (error.reason === 'unauthenticated' || error.reason === 'invalid-source')
      return { kind: 'rejected', reason: error.reason }
    if (error.reason === 'unsupported')
      return {
        kind: 'unsupported',
        reason: 'MemoryCore cannot verify this operation within its supported boundary'
      }
    return { kind: 'unverifiable', reason: error.reason }
  }
  return { kind: 'unverifiable', reason: 'unavailable' }
}

function recallFailure(error: unknown): MemoryRecall {
  const reason =
    error instanceof MemoryCoreFailure && error.reason !== 'unauthenticated'
      ? error.reason
      : 'unavailable'
  return { kind: 'degraded', reason, records: [] }
}

export function createMemoryCoreClient(
  input: MemoryCoreConfig,
  projection: 'current' | 'history' = 'current'
) {
  const configuration = MemoryCoreConfigSchema.safeParse(input)
  if (!configuration.success) throw new Error('Invalid MemoryCore configuration')
  const config = configuration.data
  const request = createMemoryCoreHttp(config, projection)
  const unsupportedSemantic =
    config.recallMode === 'semantic' && config.semanticProtocol === undefined

  function envelopeFor(value: MemoryWrite) {
    if (!value.record.sources.every((source) => sourceBelongsToScope(source, value.scope))) {
      throw new MemoryCoreFailure('invalid-source')
    }
    return MemoryEnvelopeSchema.parse({
      ...value,
      format: value.record.sources.some((source) => 'kind' in source)
        ? 'orca-project-memory-v2'
        : 'orca-project-memory-v1'
    })
  }

  async function reconcile(
    value: MemoryWrite,
    signal: AbortSignal
  ): Promise<MemoryMutationResult | { kind: 'not-observed' }> {
    if (unsupportedSemantic) throw new MemoryCoreFailure('unsupported')
    const expected = envelopeFor(value)
    const inventory = await readMemoryInventory({
      config,
      request,
      scope: value.scope,
      signal,
      sessionId: memoryCoreSession(value),
      requireSemanticIndex: config.recallMode === 'semantic'
    })
    if (inventory.length === 0) return { kind: 'not-observed' }
    if (
      !inventory.every((item) => JSON.stringify(item.decoded.envelope) === JSON.stringify(expected))
    ) {
      throw new MemoryCoreFailure('invalid-source')
    }
    return { kind: 'applied', recordIds: inventory.map((item) => item.message.id) }
  }

  const port: MemoryPort = {
    async write(input) {
      const { signal, ...candidate } = input
      const parsed = MemoryWriteSchema.safeParse(candidate)
      if (!parsed.success) return { kind: 'rejected', reason: 'invalid-source' }
      try {
        const value = parsed.data
        const content = JSON.stringify(envelopeFor(value))
        if (content.length > 8192)
          return {
            kind: 'unsupported',
            reason: 'MemoryCore v3 conversation content exceeds 8192 characters'
          }
        const existing = await reconcile(value, signal)
        if (existing.kind !== 'not-observed') return existing
        const result = MemoryCoreAddedSchema.safeParse(
          await request(
            '/v3/conversation/add',
            {
              ...memoryCoreScope(config, value.scope),
              ...(config.recallMode === 'semantic' ? { orca_semantic_v1: true } : {}),
              session_id: memoryCoreSession(value),
              messages: [{ role: 'user', content }]
            },
            signal
          )
        )
        if (!result.success) throw new MemoryCoreFailure('unavailable')
        if (config.recallMode === 'semantic')
          requireIndexedRecords(result.data.orca_semantic_v1, result.data.accepted_ids)
        return { kind: 'applied', recordIds: result.data.accepted_ids }
      } catch (error) {
        return mutationFailure(error)
      }
    },
    async read(input) {
      const { kind, signal, ...candidate } = input
      if (kind === 'lookup') {
        const parsed = MemoryWriteSchema.safeParse(candidate)
        if (!parsed.success) return { kind: 'rejected', reason: 'invalid-source' }
        try {
          return await reconcile(parsed.data, signal)
        } catch (error) {
          return mutationFailure(error)
        }
      }
      const parsed = MemoryCoreQuerySchema.safeParse(candidate)
      if (!parsed.success) return { kind: 'degraded', reason: 'invalid-source', records: [] }
      if (unsupportedSemantic) return { kind: 'degraded', reason: 'unsupported', records: [] }
      try {
        const { scope, text, limit } = parsed.data
        const result = MemoryCoreSearchSchema.safeParse(
          await request(
            '/v3/conversation/search',
            {
              ...memoryCoreScope(config, scope),
              ...(config.recallMode === 'semantic' ? { orca_semantic_v1: true } : {}),
              query: text,
              limit
            },
            signal
          )
        )
        if (!result.success) throw new MemoryCoreFailure('invalid-source')
        if (config.recallMode === 'semantic') {
          const status = result.data.orca_semantic_v1?.status ?? 'unsupported'
          if (status !== 'completed') throw new MemoryCoreFailure(status)
        }
        const records = result.data.messages.map(
          (message) => decodeMemoryRecord(message, scope, config).record
        )
        if (
          new Set(records.map((record) => record.recordId)).size !== records.length ||
          records.length > limit
        ) {
          throw new MemoryCoreFailure('invalid-source')
        }
        return { kind: 'available', mode: config.recallMode, records }
      } catch (error) {
        return recallFailure(error)
      }
    },
    async delete(input) {
      const { signal, ...candidate } = input
      const parsed = MemoryDeleteSchema.safeParse(candidate)
      if (!parsed.success) return { kind: 'rejected', reason: 'invalid-source' }
      try {
        const value = parsed.data
        if (!value.sources.every((source) => sourceBelongsToScope(source, value.scope)))
          throw new MemoryCoreFailure('invalid-source')
        const scoped = await readMemoryInventory({
          config,
          request,
          scope: value.scope,
          signal,
          sessionId: memoryCoreSession(value)
        })
        const inventory = value.recordIds.every((id) =>
          scoped.some((item) => item.message.id === id)
        )
          ? scoped
          : await readMemoryInventory({ config, request, scope: value.scope, signal })
        const targets = [...new Set(value.recordIds)].map((id) =>
          inventory.find((item) => item.message.id === id)
        )
        const sources = new Set(value.sources.map((source) => JSON.stringify(source)))
        const sessions = new Map<string, string[]>()
        for (const target of targets) {
          if (
            !target ||
            target.decoded.envelope.generation > value.generation ||
            !target.decoded.record.sources.every((source) => sources.has(JSON.stringify(source)))
          ) {
            throw new MemoryCoreFailure('invalid-source')
          }
          const session = memoryCoreSession(target.decoded.envelope)
          sessions.set(session, [...(sessions.get(session) ?? []), target.message.id])
        }
        for (const [session, ids] of sessions) {
          const result = MemoryCoreDeletedSchema.safeParse(
            await request(
              '/v3/conversation/delete',
              {
                ...memoryCoreScope(config, value.scope),
                session_id: session,
                message_ids: ids
              },
              signal
            )
          )
          if (!result.success || result.data.deleted_count !== ids.length)
            throw new MemoryCoreFailure('unavailable')
        }
        return { kind: 'applied', recordIds: [...new Set(value.recordIds)] }
      } catch (error) {
        return mutationFailure(error)
      }
    }
  }

  return {
    ...port,
    fitsWrite(value: MemoryWrite) {
      return JSON.stringify(envelopeFor(value)).length <= 8192
    },
    capabilities: {
      memory: { kind: 'supported', revision: 'memory-core-v3-l0' },
      semanticRecall:
        config.recallMode === 'semantic' && config.semanticProtocol === 'orca-semantic-v1'
          ? { kind: 'supported', revision: 'memory-core-orca-semantic-v1' }
          : { kind: 'unsupported', reason: 'Verified semantic retrieval is not configured' }
    } satisfies MemoryBackend['capabilities'],
    async health(signal: AbortSignal) {
      const parsed = MemoryCoreHealthSchema.safeParse(await request('/health', undefined, signal))
      if (!parsed.success) throw new MemoryCoreFailure('unavailable')
      return parsed.data
    }
  }
}
