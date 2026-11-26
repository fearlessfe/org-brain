import type {
  AttemptId,
  ContextPatch,
  Identity,
  Message,
  PlanVersion,
  ProjectId,
  Result,
  Snapshot,
  TurnEvent,
  TurnId,
  Usage
} from '@orca-cloud/project-assistant-contract'

import type { ExecutionCheckout } from './model.js'

export type GenerationClaim = {
  identity: Identity
  projectId: ProjectId
  turnId: TurnId
  attemptId: AttemptId
  workerId: string
  generation: number
  leaseExpiresAt: string
}
export type GenerationCommit =
  | { kind: 'extraction-complete'; checkout?: ExecutionCheckout; expectedVersion: number }
  | { kind: 'context'; checkout?: ExecutionCheckout; expectedVersion: number; patch: ContextPatch }
  | {
      kind: 'proposal'
      checkout?: ExecutionCheckout
      expectedVersion: number
      patch: ContextPatch
      messageId: Message['id']
    }
  | { kind: 'snapshot'; snapshot: Snapshot }
  | { kind: 'checkpoint'; event: TurnEvent['event'] }
  | { kind: 'complete'; text: string; usage: Usage; plan: PlanVersion | null }

export interface GenerationCommitPort {
  // Validate membership, active attempt, generation, cancellation and lease inside the write transaction.
  commit(input: {
    claim: GenerationClaim
    change: GenerationCommit
  }): Promise<Result<{ sequence: number; contextVersion: number }>>
}
