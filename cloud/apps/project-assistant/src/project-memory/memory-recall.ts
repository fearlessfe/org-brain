import {
  IdentitySchema,
  MemoryRecallSchema,
  type ContextVersion,
  type Identity,
  type MemoryRecall,
  type MemoryRecord,
  type Subject
} from '@orca-cloud/project-assistant-contract'
import type { Pool } from 'pg'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { getContextVersion } from '../project-context/context-versions.js'
import { assertContextSources } from '../project-context/context-patch.js'
import { DomainError, domainResult, fail, parseCommand } from '../project-domain/domain-error.js'
import { MemorySearchSchema, type MemoryPort } from '../ports/memory.js'
import {
  bindingColumns,
  MemoryBindingSchema,
  readMemoryStatus,
  readMemorySourceSubject,
  type MemoryBinding,
  type MemoryTransaction
} from './memory-source-state.js'
import { verifyDiscussionRecords } from './discussion-sources.js'

function matchesBinding(record: MemoryRecord, bindings: MemoryBinding[], context: ContextVersion) {
  const matches = bindings.filter((binding) => binding.remoteIds.includes(record.recordId))
  const binding = matches[0]
  return matches.length === 1 &&
    binding?.state === 'synced' &&
    binding.contextVersion === context.version &&
    binding.record.text === record.text &&
    JSON.stringify(binding.record.sources) === JSON.stringify(record.sources)
    ? binding
    : undefined
}

async function visibleRecord(
  input: MemoryTransaction & {
    record: MemoryRecord
    sourceSubject: Subject
    context: ContextVersion
  }
) {
  const { record, context } = input
  if (
    !record.sources.every((source) => {
      if (
        source.subject !== input.sourceSubject ||
        source.projectId !== input.projectId ||
        source.contextVersion !== context.version
      )
        return false
      if ('kind' in source) return true
      const entry = context.entries.find((entry) => entry.id === source.entryId)
      return (
        entry !== undefined &&
        entry.text === record.text &&
        JSON.stringify(entry.source) === JSON.stringify(source.source)
      )
    })
  )
    return false
  try {
    if (!(await verifyDiscussionRecords({ ...input, version: context.version, records: [record] })))
      return false
    await assertContextSources({
      ...input,
      sources: record.sources.flatMap((source) => ('kind' in source ? [] : [source.source]))
    })
    return true
  } catch (error) {
    if (error instanceof DomainError && error.detail.code === 'not-found') return false
    throw error
  }
}

// A shared source is trusted only through its current persisted binding and reader permissions.
export async function verifyMemoryRecords(
  input: MemoryTransaction & {
    records: MemoryRecord[]
    version: number
  }
) {
  const context = await getContextVersion(input)
  if (context.version !== input.version) return false
  if (input.records.length === 0) return true
  const author = await readMemorySourceSubject(input)
  const result = await input.client.query<Record<string, unknown>>(
    `SELECT ${bindingColumns} FROM project_assistant.memory_bindings
     WHERE project_id=$1 AND subject=$2 AND remote_ids && $3::text[]`,
    [input.projectId, author, input.records.map((record) => record.recordId)]
  )
  const bindings = result.rows.map((row) => MemoryBindingSchema.parse(row))
  for (const record of input.records) {
    const binding = matchesBinding(record, bindings, context)
    if (
      !binding ||
      !(await visibleRecord({ ...input, record, context, sourceSubject: binding.subject }))
    )
      return false
  }
  return true
}

export function createMemoryRecall(options: { pool: Pool; memory: Pick<MemoryPort, 'read'> }) {
  return {
    query(
      input: Omit<
        Extract<Parameters<MemoryPort['read']>[0], { kind: 'search' }>,
        'scope' | 'kind'
      > & { identity: Identity; projectId: string }
    ) {
      return domainResult(async (): Promise<MemoryRecall> => {
        const identity = parseCommand(IdentitySchema, input.identity)
        const query = parseCommand(MemorySearchSchema, {
          scope: { subject: identity.subject, projectId: input.projectId },
          text: input.text,
          limit: input.limit
        })
        const projectId = query.scope.projectId
        if (input.signal.aborted) fail('cancelled')
        const before = await domainTransaction(options.pool, async (client) => {
          const transaction = { client, identity, projectId }
          const context = await getContextVersion(transaction)
          const author = await readMemorySourceSubject(transaction)
          const status = await readMemoryStatus({ ...transaction, sourceSubject: author })
          const result = await client.query<Record<string, unknown>>(
            `SELECT ${bindingColumns} FROM project_assistant.memory_bindings
             WHERE project_id=$1 AND subject=$2 AND context_version=$3 AND state='synced'
             ORDER BY id LIMIT 1001`,
            [projectId, author, context.version]
          )
          const bindings = result.rows.map((row) => MemoryBindingSchema.parse(row))
          if (bindings.length > 1000) return null
          const visible = new Set<string>()
          for (const binding of bindings) {
            if (
              await visibleRecord({
                ...transaction,
                record: binding.record,
                context,
                sourceSubject: author
              })
            )
              visible.add(binding.id)
          }
          return { author, status, visible, bindings }
        })
        if (!before || before.status.kind !== 'synced')
          return {
            kind: 'degraded',
            reason: before?.status.kind === 'degraded' ? before.status.reason : 'unverified',
            records: []
          }
        let recalled: MemoryRecall
        try {
          const result = MemoryRecallSchema.safeParse(
            await options.memory.read({
              kind: 'search',
              ...query,
              scope: { projectId, subject: before.author },
              signal: input.signal
            })
          )
          recalled = result.success
            ? result.data
            : { kind: 'degraded', reason: 'invalid-source', records: [] }
        } catch {
          recalled = { kind: 'degraded', reason: 'unavailable', records: [] }
        }
        if (input.signal.aborted) fail('cancelled')
        return domainTransaction(options.pool, async (client): Promise<MemoryRecall> => {
          const transaction = { client, identity, projectId }
          const context = await getContextVersion(transaction)
          const author = await readMemorySourceSubject(transaction)
          if (context.version !== before.status.contextVersion || author !== before.author)
            return { kind: 'degraded', reason: 'unverified', records: [] }
          if (recalled.kind === 'degraded') return recalled
          const retained: typeof recalled.records = []
          const seen = new Set<string>()
          for (const record of recalled.records) {
            const binding = matchesBinding(record, before.bindings, context)
            if (!binding) return { kind: 'degraded', reason: 'invalid-source', records: [] }
            if (!before.visible.has(binding.id)) continue
            if (
              !(await verifyMemoryRecords({
                ...transaction,
                version: context.version,
                records: [record]
              }))
            )
              continue
            if (!seen.has(binding.id)) retained.push(record)
            seen.add(binding.id)
          }
          return { kind: 'available', mode: recalled.mode, records: retained }
        })
      })
    }
  }
}
