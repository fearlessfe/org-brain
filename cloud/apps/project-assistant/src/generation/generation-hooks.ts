import type {
  ContextVersion,
  ConversationId,
  ProjectId,
  Snapshot,
  Identity,
  TurnMode,
  PlanVersion,
  Usage,
  SnapshotId
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import type { GenerationClaim, GenerationCommit } from '../ports/generation.js'
export type GenerationHooks = {
  piChatEnabled?: boolean
  multiMemberExecutionEnabled?: boolean
  assertSnapshotSources?: (input: {
    client: PoolClient
    claim: GenerationClaim
    snapshotId: SnapshotId
  }) => Promise<void>
  validatePlanMode?: (input: {
    client: PoolClient
    identity: Identity
    projectId: ProjectId
    mode: TurnMode
  }) => Promise<void>
  completePlan?: (input: {
    client: PoolClient
    claim: GenerationClaim
    text: string
    usage: Usage
  }) => Promise<PlanVersion | null>

  persistSnapshot?: (input: {
    client: PoolClient
    claim: GenerationClaim
    snapshot: Snapshot
  }) => Promise<void>
  patchContext?: (
    input: { client: PoolClient; claim: GenerationClaim; conversationId: ConversationId } & Extract<
      GenerationCommit,
      { kind: 'context' }
    >
  ) => Promise<ContextVersion>
  recordChange?: (input: {
    client: PoolClient
    projectId: ProjectId
    kind: 'turn' | 'proposal'
  }) => Promise<void>
}
