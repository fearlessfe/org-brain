import type { ContextVersion, ProjectId, Snapshot } from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import type { GenerationClaim, GenerationCommit } from '../ports/generation.js'
export type GenerationHooks = {
  persistSnapshot?: (input: {
    client: PoolClient
    claim: GenerationClaim
    snapshot: Snapshot
  }) => Promise<void>
  patchContext?: (
    input: { client: PoolClient; claim: GenerationClaim } & Extract<
      GenerationCommit,
      { kind: 'context' }
    >
  ) => Promise<ContextVersion>
  recordChange?: (input: {
    client: PoolClient
    projectId: ProjectId
    kind: 'turn'
  }) => Promise<void>
}
