import {
  OperationSchemas,
  type Identity,
  type OperationInput
} from '@orca-cloud/project-assistant-contract'
import type { Pool } from 'pg'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { domainResult, parseCommand } from '../project-domain/domain-error.js'
import { getContextSnapshot } from './context-snapshot-store.js'
import {
  getContextVersion,
  patchContext,
  restoreContext,
  type ContextChangeRecorder
} from './context-versions.js'

export function createContextDomain(options: { pool: Pool; recordChange?: ContextChangeRecorder }) {
  function execute<T>(operation: Parameters<typeof domainTransaction<T>>[1]) {
    return domainResult(() => domainTransaction(options.pool, operation))
  }
  return {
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
