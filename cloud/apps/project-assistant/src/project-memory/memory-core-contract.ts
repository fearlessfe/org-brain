import { z } from 'zod'
import {
  MemoryRecordSchema,
  MemorySourceSchema,
  ProjectIdSchema,
  RequestIdSchema,
  SubjectSchema
} from '@orca-cloud/project-assistant-contract'

const SafeIntegerSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
export const MemoryScopeSchema = z
  .object({ subject: SubjectSchema, projectId: ProjectIdSchema })
  .strict()
export const MemoryWriteSchema = z
  .object({
    scope: MemoryScopeSchema,
    requestId: RequestIdSchema,
    generation: SafeIntegerSchema,
    record: MemoryRecordSchema
  })
  .strict()
export const MemoryDeleteSchema = z
  .object({
    scope: MemoryScopeSchema,
    requestId: RequestIdSchema,
    generation: SafeIntegerSchema,
    sources: z.array(MemorySourceSchema).min(1).max(500),
    recordIds: z.array(z.string().min(1).max(512)).min(1).max(1000)
  })
  .strict()
export const MemoryQuerySchema = z
  .object({
    scope: MemoryScopeSchema,
    text: z.string().min(1).max(2048),
    limit: z.number().int().min(1).max(100)
  })
  .strict()
export const MemoryEnvelopeSchema = MemoryWriteSchema.extend({
  format: z.literal('orca-project-memory-v1')
})
export type MemoryEnvelope = z.infer<typeof MemoryEnvelopeSchema>
export type MemoryWrite = z.infer<typeof MemoryWriteSchema>
export type MemoryDelete = z.infer<typeof MemoryDeleteSchema>
export const MemoryCoreConfigSchema = z
  .object({
    url: z
      .string()
      .url()
      .refine((value) => {
        const url = new URL(value)
        return (
          !url.username &&
          !url.password &&
          !url.search &&
          !url.hash &&
          url.pathname === '/' &&
          (url.protocol === 'https:' ||
            (url.protocol === 'http:' &&
              ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
        )
      }),
    apiKey: z
      .string()
      .min(1)
      .max(4096)
      .regex(/^[^\s]+$/),
    serviceId: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[a-zA-Z0-9:_-]+$/),
    teamPrefix: z
      .string()
      .min(1)
      .max(100)
      .regex(/^[a-zA-Z0-9:_-]+$/)
      .default('orca-project-assistant-'),
    recallMode: z.enum(['semantic', 'keyword']).default('semantic'),
    timeoutMs: z.number().int().min(1).max(60_000).default(10_000),
    maxScanRecords: z.number().int().min(1).max(1000).default(1000)
  })
  .strict()
export type MemoryCoreConfig = z.input<typeof MemoryCoreConfigSchema>
export type ValidMemoryCoreConfig = z.infer<typeof MemoryCoreConfigSchema>
export const MemoryCoreMessageSchema = z.object({
  id: z.string().min(1).max(512),
  role: z.literal('user'),
  content: z.string().min(1).max(8192),
  session_id: z.string().optional(),
  team_id: z.string().optional(),
  user_id: z.string().optional(),
  agent_id: z.string().optional()
})
export type MemoryCoreMessage = z.infer<typeof MemoryCoreMessageSchema>
export const MemoryCorePageSchema = z.object({
  messages: z.array(MemoryCoreMessageSchema).max(100),
  total: SafeIntegerSchema
})
export const MemoryCoreSearchSchema = z.object({
  messages: z.array(MemoryCoreMessageSchema).max(100)
})
export const MemoryCoreAddedSchema = z.object({
  accepted_ids: z.array(z.string().min(1).max(512)).length(1),
  total_count: z.literal(1)
})
export const MemoryCoreDeletedSchema = z.object({ deleted_count: SafeIntegerSchema })
export const MemoryCoreHealthSchema = z.object({
  status: z.literal('ok'),
  version: z.string().min(1),
  stores: z.object({ vectorStore: z.boolean(), embeddingService: z.boolean() })
})

export function memoryCoreScope(
  config: ValidMemoryCoreConfig,
  scope: z.infer<typeof MemoryScopeSchema>
) {
  return {
    team_id: `${config.teamPrefix}${scope.projectId}`,
    user_id: scope.subject,
    agent_id: `project-assistant:${scope.projectId}`
  }
}

export function memoryCoreSession(input: Pick<MemoryWrite, 'requestId' | 'generation'>) {
  return `orca-memory:${input.requestId}:${input.generation}`
}

export function sourceBelongsToScope(
  source: z.infer<typeof MemorySourceSchema>,
  scope: z.infer<typeof MemoryScopeSchema>
) {
  return source.subject === scope.subject && source.projectId === scope.projectId
}
