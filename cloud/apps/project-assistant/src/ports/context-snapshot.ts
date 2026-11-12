import type {
  AttemptId,
  ContextVersion,
  Identity,
  MemoryRecall,
  Message,
  PlanVersion,
  ProjectId,
  Result,
  Snapshot
} from '@orca-cloud/project-assistant-contract'

export interface ContextSnapshotPort {
  assemble(input: {
    identity: Identity
    projectId: ProjectId
    attemptId: AttemptId
    context: ContextVersion
    memory: MemoryRecall
    history: Message[]
    currentMessage: Message
    plan: PlanVersion | null
    model: string
    templateVersion: string
    budget: { inputTokens: number; contextTokens: number; outputTokens: number }
    signal: AbortSignal
  }): Promise<Result<Snapshot>>
}
