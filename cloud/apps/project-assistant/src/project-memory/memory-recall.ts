import {
  IdentitySchema,
  MemoryRecallSchema,
  type Identity,
  type MemoryRecall
} from '@orca-cloud/project-assistant-contract'
import type { Pool } from 'pg'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { getContextVersion } from '../project-context/context-versions.js'
import { assertContextSources } from '../project-context/context-patch.js'
import { domainResult, fail, parseCommand } from '../project-domain/domain-error.js'
import { MemoryQuerySchema } from './memory-core-contract.js'
import { bindingColumns, MemoryBindingSchema, readMemoryStatus } from './memory-source-state.js'
import type { MemorySyncTransport } from './memory-sync.js'

export function createMemoryRecall(options: {
  pool: Pool
  memory: Pick<MemorySyncTransport, 'query'>
}) {
  return {
    query(
      input: Omit<Parameters<MemorySyncTransport['query']>[0], 'scope'> & {
        identity: Identity
        projectId: string
      }
    ) {
      return domainResult(async (): Promise<MemoryRecall> => {
        const identity = parseCommand(IdentitySchema, input.identity)
        const query = parseCommand(MemoryQuerySchema, {
          scope: { subject: identity.subject, projectId: input.projectId },
          text: input.text,
          limit: input.limit
        })
        const projectId = query.scope.projectId
        if (input.signal.aborted) fail('cancelled')
        const before = await domainTransaction(options.pool, (client) =>
          readMemoryStatus({ client, identity, projectId })
        )
        if (before.kind !== 'synced')
          return {
            kind: 'degraded',
            reason: before.kind === 'degraded' ? before.reason : 'unverified',
            records: []
          }
        let recalled: MemoryRecall
        try {
          const result = MemoryRecallSchema.safeParse(
            await options.memory.query({ ...query, signal: input.signal })
          )
          recalled = result.success
            ? result.data
            : { kind: 'degraded', reason: 'invalid-source', records: [] }
        } catch {
          recalled = { kind: 'degraded', reason: 'unavailable', records: [] }
        }
        if (input.signal.aborted) fail('cancelled')
        return domainTransaction(options.pool, async (client): Promise<MemoryRecall> => {
          const context = await getContextVersion({ client, identity, projectId })
          if (context.version !== before.contextVersion)
            return { kind: 'degraded', reason: 'unverified', records: [] }
          if (recalled.kind === 'degraded') return recalled
          const found = await client.query<Record<string, unknown>>(
            `SELECT ${bindingColumns} FROM project_assistant.memory_bindings
             WHERE project_id=$1 AND subject=$2 AND remote_ids && $3::text[]`,
            [projectId, identity.subject, recalled.records.map((record) => record.recordId)]
          )
          const bindings = found.rows.map((row) => MemoryBindingSchema.parse(row))
          const retained: typeof recalled.records = []
          const seen = new Set<string>()
          for (const record of recalled.records) {
            const matches = bindings.filter((binding) =>
              binding.remoteIds.includes(record.recordId)
            )
            const binding = matches[0]
            if (
              matches.length !== 1 ||
              !binding ||
              binding.state !== 'synced' ||
              binding.contextVersion !== context.version ||
              binding.record.text !== record.text ||
              JSON.stringify(binding.record.sources) !== JSON.stringify(record.sources) ||
              !record.sources.every((source) => {
                const entry = context.entries.find((entry) => entry.id === source.entryId)
                return (
                  source.subject === identity.subject &&
                  source.projectId === projectId &&
                  source.contextVersion === context.version &&
                  entry !== undefined &&
                  entry.text === record.text &&
                  JSON.stringify(entry.source) === JSON.stringify(source.source)
                )
              })
            )
              return { kind: 'degraded', reason: 'invalid-source', records: [] }
            await assertContextSources({
              client,
              identity,
              projectId,
              sources: record.sources.map((source) => source.source)
            })
            if (!seen.has(binding.id)) retained.push(record)
            seen.add(binding.id)
          }
          return { kind: 'available', mode: recalled.mode, records: retained }
        })
      })
    }
  }
}
