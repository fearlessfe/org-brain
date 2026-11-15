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
  readMemorySourceSubject,
  type MemoryBinding,
  type MemoryTransaction
} from './memory-source-state.js'
import { requireProject } from '../project-domain/project-access.js'
import { verifyDiscussionRecords } from './discussion-sources.js'

type ScopedBinding = MemoryBinding & { projection: 'current' | 'history' }

function matchesBinding(record: MemoryRecord, bindings: ScopedBinding[], context: ContextVersion) {
  const matches = bindings.filter((binding) => binding.remoteIds.includes(record.recordId))
  const binding = matches[0]
  return matches.length === 1 &&
    binding?.state === 'synced' &&
    (binding.projection === 'history'
      ? binding.contextVersion <= context.version &&
        record.sources.every((source) => 'kind' in source)
      : binding.contextVersion === context.version) &&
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
    bindingVersion?: number
  }
) {
  const { record, context } = input
  const version = input.bindingVersion ?? context.version
  const messageIds = record.sources.flatMap((source) =>
    'kind' in source
      ? [source.messageId]
      : source.source.kind === 'message'
        ? [source.source.messageId]
        : []
  )
  if (
    (
      await input.client.query(
        'SELECT 1 FROM project_assistant.withdrawn_messages WHERE message_id=ANY($1::uuid[]) LIMIT 1',
        [messageIds]
      )
    ).rows.length
  )
    return false
  if (
    !record.sources.every((source) => {
      if (
        source.subject !== input.sourceSubject ||
        source.projectId !== input.projectId ||
        source.contextVersion !== version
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
    if (!(await verifyDiscussionRecords({ ...input, version, records: [record] }))) return false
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

async function candidateBindings(
  input: MemoryTransaction & {
    records: MemoryRecord[]
    author: Subject
    projection: 'current' | 'history'
  }
) {
  if (input.records.length > 100) return null
  const table =
    input.projection === 'history'
      ? 'project_assistant.memory_history_bindings'
      : 'project_assistant.memory_bindings'
  const result = await input.client.query<Record<string, unknown>>(
    `SELECT ${bindingColumns} FROM ${table}
     WHERE project_id=$1 AND subject=$2 AND remote_ids && $3::text[]
       ${
         input.projection === 'history'
           ? `AND EXISTS(SELECT 1 FROM project_assistant.long_conversation_workspaces w WHERE w.project_id=$1 AND w.enabled)
         AND EXISTS(SELECT 1 FROM project_assistant.conversation_completion_events e WHERE e.id=source_event_id AND e.valid)`
           : ''
       }
       LIMIT $4`,
    [
      input.projectId,
      input.author,
      input.records.map((record) => record.recordId),
      input.records.length + 1
    ]
  )
  return result.rows.length > input.records.length
    ? null
    : result.rows.map((row) => ({
        ...MemoryBindingSchema.parse(row),
        projection: input.projection
      }))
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
  const current = await candidateBindings({ ...input, author, projection: 'current' })
  const project = await requireProject(input)
  const historical = await candidateBindings({
    ...input,
    author: project.owner,
    projection: 'history'
  })
  if (!current || !historical) return false
  const bindings = [...current, ...historical]
  for (const record of input.records) {
    const binding = matchesBinding(record, bindings, context)
    if (
      !binding ||
      !(await visibleRecord({
        ...input,
        record,
        context,
        sourceSubject: binding.subject,
        bindingVersion: binding.contextVersion
      }))
    )
      return false
  }
  return true
}

export function createMemoryRecall(options: {
  pool: Pool
  memory: Pick<MemoryPort, 'read'>
  projection?: 'current' | 'history'
}) {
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
          const author =
            options.projection === 'history'
              ? (await requireProject(transaction)).owner
              : await readMemorySourceSubject(transaction)
          return { author, version: context.version }
        })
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
          const author =
            options.projection === 'history'
              ? (await requireProject(transaction)).owner
              : await readMemorySourceSubject(transaction)
          if (context.version !== before.version || author !== before.author)
            return { kind: 'degraded', reason: 'unverified', records: [] }
          if (recalled.kind === 'degraded') return recalled
          if (
            recalled.records.length > query.limit ||
            new Set(recalled.records.map((r) => r.recordId)).size !== recalled.records.length
          )
            return { kind: 'degraded', reason: 'invalid-source', records: [] }
          const bindings = await candidateBindings({
            ...transaction,
            author,
            records: recalled.records,
            projection: options.projection ?? 'current'
          })
          if (!bindings) return { kind: 'degraded', reason: 'invalid-source', records: [] }
          const retained: typeof recalled.records = []
          const seen = new Set<string>()
          for (const record of recalled.records) {
            const binding = matchesBinding(record, bindings, context)
            if (!binding) return { kind: 'degraded', reason: 'invalid-source', records: [] }
            if (
              !(await visibleRecord({
                ...transaction,
                record,
                context,
                sourceSubject: binding.subject,
                bindingVersion: binding.contextVersion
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
