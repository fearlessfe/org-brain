import {
  OperationSchemas,
  type Identity,
  type OperationInput,
  MemoryIndexStatusSchema
} from '@orca-cloud/project-assistant-contract'
import type { Pool } from 'pg'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { domainResult, parseCommand } from '../project-domain/domain-error.js'
import {
  listContextProposals,
  resolveContextProposal,
  type ProposalChangeRecorder
} from './context-proposals.js'
import { getContextSnapshot, getTurnSnapshot } from './context-snapshot-store.js'
import { getContextVersion, patchContext, restoreContext } from './context-versions.js'
import { readOfficialMemoryIndexStatus } from '../official-memory/workspace-status.js'

export function createContextDomain(options: {
  pool: Pool
  recordChange?: ProposalChangeRecorder
  memoryEnabled?: boolean
}) {
  function execute<T>(operation: Parameters<typeof domainTransaction<T>>[1]) {
    return domainResult(() => domainTransaction(options.pool, operation))
  }
  return {
    getTurnSnapshot: (input: { identity: Identity; input: OperationInput<'getTurnSnapshot'> }) =>
      execute((client) => getTurnSnapshot({ ...input, client })),
    getMemoryStatus: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'getMemoryStatus'>
    }) =>
      execute(async (client) => {
        const { projectId } = parseCommand(OperationSchemas.getMemoryStatus.input, input)
        const context = await getContextVersion({ client, identity, projectId })
        return MemoryIndexStatusSchema.parse(
          options.memoryEnabled
            ? await readOfficialMemoryIndexStatus(client, projectId, context.version)
            : {
                kind: 'degraded',
                contextVersion: context.version,
                reason: 'unsupported',
                cleanup: { kind: 'degraded', reason: 'unsupported' }
              }
        )
      }),
    listProposals: (input: { identity: Identity; input: OperationInput<'listProposals'> }) =>
      execute((client) => listContextProposals({ ...input, client })),
    resolveProposal: (input: { identity: Identity; input: OperationInput<'resolveProposal'> }) =>
      execute((client) =>
        resolveContextProposal({ ...input, client, recordChange: options.recordChange })
      ),
    getContext: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'getContext'>
    }) =>
      execute((client) =>
        getContextVersion({
          client,
          identity,
          ...parseCommand(OperationSchemas.getContext.input, input)
        })
      ),
    patchContext: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'patchContext'>
    }) =>
      execute((client) =>
        patchContext({ client, identity, input, recordChange: options.recordChange })
      ),
    restoreContext: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'restoreContext'>
    }) =>
      execute((client) =>
        restoreContext({ client, identity, input, recordChange: options.recordChange })
      ),
    getSnapshot: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'getSnapshot'>
    }) => execute((client) => getContextSnapshot({ client, identity, input }))
  }
}
export type ContextDomain = ReturnType<typeof createContextDomain>
