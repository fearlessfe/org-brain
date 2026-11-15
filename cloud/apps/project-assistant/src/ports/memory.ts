import type { CapabilitiesSchema } from '@orca-cloud/project-assistant-contract'
import {
  MemoryRecordSchema,
  ProjectIdSchema,
  RequestIdSchema,
  SubjectSchema,
  type MemoryRecall,
  type MemorySource
} from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'
import type { WorkspaceMemoryPort } from '../project-memory/workspace-memory-contract.js'

export const MemoryScopeSchema = z
  .object({ subject: SubjectSchema, projectId: ProjectIdSchema })
  .strict()
export const MemoryWriteSchema = z
  .object({
    scope: MemoryScopeSchema,
    requestId: RequestIdSchema,
    generation: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    record: MemoryRecordSchema
  })
  .strict()
export const MemorySearchSchema = z
  .object({
    scope: MemoryScopeSchema,
    text: z.string().min(1).max(128_000),
    limit: z.number().int().min(1).max(100)
  })
  .strict()
const mutationVariants = [
  z.object({ kind: z.literal('applied'), recordIds: z.array(z.string().min(1)) }).strict(),
  z
    .object({ kind: z.literal('unverifiable'), reason: z.enum(['timeout', 'unavailable']) })
    .strict(),
  z.object({ kind: z.literal('unsupported'), reason: z.string() }).strict(),
  z
    .object({ kind: z.literal('rejected'), reason: z.enum(['unauthenticated', 'invalid-source']) })
    .strict()
] as const
export const MemoryMutationResultSchema = z.discriminatedUnion('kind', [...mutationVariants])
export const MemoryObservationSchema = z.discriminatedUnion('kind', [
  ...mutationVariants,
  z.object({ kind: z.literal('not-observed') }).strict()
])
export type MemoryScope = z.infer<typeof MemoryScopeSchema>
export type MemoryWrite = z.infer<typeof MemoryWriteSchema>
export type MemoryMutationResult = z.infer<typeof MemoryMutationResultSchema>
export type MemoryRead =
  | ({ kind: 'search'; signal: AbortSignal } & z.infer<typeof MemorySearchSchema>)
  | ({ kind: 'lookup'; signal: AbortSignal } & MemoryWrite)

export type MemoryPort = {
  write(input: MemoryWrite & { signal: AbortSignal }): Promise<MemoryMutationResult>
  read(input: MemoryRead): Promise<MemoryRecall | z.infer<typeof MemoryObservationSchema>>
  delete(input: {
    scope: MemoryScope
    requestId: MemoryWrite['requestId']
    generation: number
    sources: MemorySource[]
    recordIds: string[]
    signal: AbortSignal
  }): Promise<MemoryMutationResult>
}

export type MemoryBackend = {
  port: MemoryPort
  capabilities: Pick<z.infer<typeof CapabilitiesSchema>, 'memory' | 'semanticRecall'>
  fitsWrite(input: MemoryWrite): boolean
  workspaces?: WorkspaceMemoryPort
  history?: MemoryPort & { fitsWrite: MemoryBackend['fitsWrite'] }
}
