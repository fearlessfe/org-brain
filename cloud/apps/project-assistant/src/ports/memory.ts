import type {
  MemoryRecall,
  MemoryRecord,
  MemorySource,
  ProjectId,
  RequestId,
  Subject
} from '@orca-cloud/project-assistant-contract'

export type MemoryScope = { subject: Subject; projectId: ProjectId }
export type MemoryMutationResult =
  | { kind: 'applied'; recordIds: string[] }
  | { kind: 'unverifiable'; reason: 'timeout' | 'unavailable' }
  | { kind: 'unsupported'; reason: string }
  | { kind: 'rejected'; reason: 'unauthenticated' | 'invalid-source' }

export interface MemoryPort {
  write(input: {
    scope: MemoryScope
    requestId: RequestId
    generation: number
    record: MemoryRecord
    signal: AbortSignal
  }): Promise<MemoryMutationResult>
  query(input: {
    scope: MemoryScope
    text: string
    limit: number
    signal: AbortSignal
  }): Promise<MemoryRecall>
  delete(input: {
    scope: MemoryScope
    requestId: RequestId
    generation: number
    sources: MemorySource[]
    recordIds: string[]
    signal: AbortSignal
  }): Promise<MemoryMutationResult>
}
