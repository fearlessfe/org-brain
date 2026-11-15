import {
  IdentitySchema,
  ProjectIdSchema,
  type Identity,
  type ProjectId
} from '@orca-cloud/project-assistant-contract'
import type { Pool } from 'pg'
import { z } from 'zod'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { domainResult, fail, parseCommand } from '../project-domain/domain-error.js'
import {
  MemoryObservationSchema,
  type MemoryMutationResult,
  type MemoryPort,
  type MemoryBackend
} from '../ports/memory.js'
import { prepareDiscussionSources } from './discussion-sources.js'
import {
  acquireMemorySyncClaim,
  memoryClaimTransaction,
  releaseMemorySyncClaim
} from './memory-sync-claim.js'
import {
  bindingColumns,
  MemoryBindingSchema,
  prepareMemorySources,
  readMemoryStatus,
  type MemoryBinding,
  type MemoryFailure
} from './memory-source-state.js'

const ConfigSchema = z
  .object({
    leaseMs: z.number().int().min(1000).max(300_000).default(60_000),
    requestTimeoutMs: z.number().int().min(1).max(60_000).default(10_000),
    maxRecordsPerRun: z.number().int().min(1).max(500).default(100),
    retryDelayMs: z.number().int().min(0).max(60_000).default(1000),
    recheckDelayMs: z.number().int().min(0).max(86_400_000).default(60_000)
  })
  .strict()
  .refine((config) => config.requestTimeoutMs < config.leaseMs / 2)
type Outcome =
  | { kind: 'synced'; recordIds: string[] }
  | { kind: 'retired'; recordIds: [] }
  | { kind: 'unverifiable'; recordIds: string[]; reason: MemoryFailure }

function failed(
  result: Exclude<MemoryMutationResult, { kind: 'applied' }>,
  binding: MemoryBinding
): Outcome {
  return {
    kind: 'unverifiable',
    recordIds: binding.remoteIds,
    reason:
      result.kind === 'unsupported'
        ? 'unsupported'
        : result.kind === 'rejected'
          ? result.reason === 'unauthenticated'
            ? 'unavailable'
            : 'invalid-source'
          : result.reason
  }
}

export function createMemorySync(options: {
  pool: Pool
  memory: MemoryPort
  fitsWrite: MemoryBackend['fitsWrite']
  config?: z.input<typeof ConfigSchema>
}) {
  const config = ConfigSchema.parse(options.config ?? {})
  return {
    status(input: { identity: Identity; projectId: ProjectId }) {
      return domainResult(() =>
        domainTransaction(options.pool, (client) =>
          readMemoryStatus({
            client,
            identity: parseCommand(IdentitySchema, input.identity),
            projectId: parseCommand(ProjectIdSchema, input.projectId)
          })
        )
      )
    },
    syncProject(input: { identity: Identity; projectId: ProjectId; signal: AbortSignal }) {
      return domainResult(async () => {
        const identity = parseCommand(IdentitySchema, input.identity)
        const projectId = parseCommand(ProjectIdSchema, input.projectId)
        const checkCancelled = () => {
          if (input.signal.aborted) fail('cancelled')
        }
        checkCancelled()
        const claim = await acquireMemorySyncClaim({
          pool: options.pool,
          identity,
          projectId,
          leaseMs: config.leaseMs
        })
        if (!claim) return { kind: 'busy' as const }
        const transaction = <T>(operation: Parameters<typeof memoryClaimTransaction<T>>[1]) =>
          memoryClaimTransaction({ pool: options.pool, claim, leaseMs: config.leaseMs }, operation)
        try {
          await transaction(async (client) => {
            const context = await prepareMemorySources({ client, identity, projectId })
            await prepareDiscussionSources({
              client,
              identity,
              projectId,
              context,
              fitsWrite: options.fitsWrite
            })
          })
          const due = await transaction(async (client) => {
            const rows = await client.query<Record<string, unknown>>(
              `SELECT ${bindingColumns} FROM project_assistant.memory_bindings
               WHERE project_id=$1 AND subject=$2 AND next_attempt_at<=clock_timestamp()
               ORDER BY context_version,next_attempt_at,id LIMIT $3`,
              [projectId, identity.subject, config.maxRecordsPerRun]
            )
            return rows.rows.map((row) => MemoryBindingSchema.parse(row))
          })
          let processed = 0
          for (const binding of due) {
            checkCancelled()
            const state = await transaction(async (client) => {
              const status = await readMemoryStatus({ client, identity, projectId })
              const source = binding.record.sources[0]
              const available =
                source && 'kind' in source
                  ? (
                      await client.query(
                        `SELECT 1 FROM project_assistant.memory_discussion_messages WHERE message_id=$1 AND attempt_id=$2 AND context_version=$3`,
                        [source.messageId, source.attemptId, source.contextVersion]
                      )
                    ).rows.length === 1
                  : true
              return { ...status, available }
            })
            const obsolete = binding.contextVersion !== state.contextVersion || !state.available
            if (!obsolete && state.cleanup.kind !== 'clear-at-last-check') continue
            const write = {
              scope: { subject: identity.subject, projectId },
              requestId: binding.id,
              generation: binding.contextVersion,
              record: binding.record
            }
            const remote = async <T>(operation: (signal: AbortSignal) => Promise<T>) => {
              checkCancelled()
              await transaction(async () => {})
              return operation(
                AbortSignal.any([input.signal, AbortSignal.timeout(config.requestTimeoutMs)])
              )
            }
            let outcome: Outcome
            try {
              const observed = await remote((signal) =>
                options.memory
                  .read({ kind: 'lookup', ...write, signal })
                  .then((result) => MemoryObservationSchema.parse(result))
              )
              if (obsolete) {
                if (observed.kind === 'not-observed') outcome = { kind: 'retired', recordIds: [] }
                else if (observed.kind !== 'applied') outcome = failed(observed, binding)
                else {
                  const deleted = await remote((signal) =>
                    options.memory.delete({
                      scope: write.scope,
                      requestId: write.requestId,
                      generation: write.generation,
                      sources: binding.record.sources,
                      recordIds: observed.recordIds,
                      signal
                    })
                  )
                  if (deleted.kind !== 'applied' && deleted.kind !== 'unverifiable')
                    outcome = failed(deleted, binding)
                  else {
                    const after = await remote((signal) =>
                      options.memory
                        .read({ kind: 'lookup', ...write, signal })
                        .then((result) => MemoryObservationSchema.parse(result))
                    )
                    outcome =
                      after.kind === 'not-observed'
                        ? { kind: 'retired', recordIds: [] }
                        : after.kind === 'applied'
                          ? {
                              kind: 'unverifiable',
                              recordIds: after.recordIds,
                              reason: 'unverified'
                            }
                          : failed(after, binding)
                  }
                }
              } else {
                const written =
                  observed.kind === 'not-observed'
                    ? await remote((signal) => options.memory.write({ ...write, signal }))
                    : observed
                outcome =
                  written.kind === 'applied'
                    ? { kind: 'synced', recordIds: [...new Set(written.recordIds)] }
                    : failed(written, binding)
              }
            } catch {
              outcome = {
                kind: 'unverifiable',
                recordIds: binding.remoteIds,
                reason: 'unavailable'
              }
            }
            checkCancelled()
            const delay =
              outcome.kind === 'unverifiable'
                ? Math.min(60_000, config.retryDelayMs * 2 ** Math.min(binding.attempts, 6))
                : config.recheckDelayMs
            await transaction((client) =>
              client.query(
                `UPDATE project_assistant.memory_bindings SET state=$2,remote_ids=$3,failure_reason=$4,
               attempts=attempts+1,checked_at=clock_timestamp(),next_attempt_at=clock_timestamp()+$5*interval '1 millisecond'
               WHERE id=$1 AND project_id=$6 AND subject=$7`,
                [
                  binding.id,
                  outcome.kind,
                  outcome.recordIds,
                  outcome.kind === 'unverifiable' ? outcome.reason : null,
                  delay,
                  projectId,
                  identity.subject
                ]
              )
            )
            processed++
          }
          const status = await transaction((client) =>
            readMemoryStatus({ client, identity, projectId })
          )
          return { kind: 'processed' as const, processed, status }
        } finally {
          await releaseMemorySyncClaim(options.pool, claim)
        }
      })
    }
  }
}
