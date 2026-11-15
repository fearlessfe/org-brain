import {
  OperationSchemas,
  WatchTurnSchema,
  type Identity,
  type OperationInput,
  type TurnId,
  type ApiError
} from '@orca-cloud/project-assistant-contract'
import type { Pool } from 'pg'
import type { z } from 'zod'
import type {
  GenerationClaim,
  GenerationCommit,
  GenerationCommitPort
} from '../ports/generation.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { domainResult, parseCommand } from '../project-domain/domain-error.js'
import { authorizeTurn } from './generation-records.js'
import { claimTurn, renewClaim, recoverExpired } from './generation-claims.js'
import { commitGeneration, failGeneration, interruptGeneration } from './generation-commit.js'
import { readTurnEvents } from './turn-events.js'
import { submitTurn, attemptCommand } from './turn-commands.js'
import type { GenerationHooks } from './generation-hooks.js'

export function createGenerationDomain(options: { pool: Pool; hooks?: GenerationHooks }) {
  const hooks = options.hooks ?? {}
  function execute<T>(operation: Parameters<typeof domainTransaction<T>>[1]) {
    return domainResult(() => domainTransaction(options.pool, operation))
  }
  const commit: GenerationCommitPort['commit'] = ({ claim, change }) =>
    execute((client) => commitGeneration({ client, claim, change, hooks }))
  return {
    submitTurn: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'submitTurn'>
    }) => execute((client) => submitTurn(client, identity, input, hooks)),
    getTurn: ({ identity, input }: { identity: Identity; input: OperationInput<'getTurn'> }) =>
      execute(async (client) => {
        const command = parseCommand(OperationSchemas.getTurn.input, input)
        return (await authorizeTurn({ client, identity, turnId: command.turnId })).record.turn
      }),
    retryTurn: ({ identity, input }: { identity: Identity; input: OperationInput<'retryTurn'> }) =>
      execute((client) => attemptCommand(client, identity, 'retryTurn', input, hooks)),
    cancelTurn: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'cancelTurn'>
    }) => execute((client) => attemptCommand(client, identity, 'cancelTurn', input, hooks)),
    claim: (input: { identity: Identity; turnId: TurnId; workerId: string; leaseMs: number }) =>
      execute((client) => claimTurn({ ...input, client, hooks })),
    renew: ({ claim, leaseMs }: { claim: GenerationClaim; leaseMs: number }) =>
      execute((client) => renewClaim(client, claim, leaseMs, hooks)),
    commit,
    fail: ({ claim, error }: { claim: GenerationClaim; error: ApiError }) =>
      execute((client) => failGeneration({ client, claim, error, hooks })),
    interrupt: ({ claim }: { claim: GenerationClaim }) =>
      execute((client) => interruptGeneration({ client, claim, hooks })),
    readEvents: ({
      identity,
      input
    }: {
      identity: Identity
      input: z.input<typeof WatchTurnSchema>
    }) => execute((client) => readTurnEvents(client, identity, input)),
    recoverExpired: ({ limit = 100 }: { limit?: number } = {}) =>
      domainResult(() => recoverExpired(options.pool, hooks, limit))
  }
}
export type GenerationDomain = ReturnType<typeof createGenerationDomain>
export type { GenerationClaim, GenerationCommit }
