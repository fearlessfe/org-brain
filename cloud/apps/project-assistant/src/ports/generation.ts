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
  | { kind: 'extraction-complete'; expectedVersion: number }
  | { kind: 'context'; expectedVersion: number; patch: ContextPatch }
  | { kind: 'proposal'; expectedVersion: number; patch: ContextPatch; messageId: Message['id'] }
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
