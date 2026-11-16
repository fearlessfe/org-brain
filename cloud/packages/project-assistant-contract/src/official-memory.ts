import { z } from 'zod'
import { ProjectIdSchema, ConversationIdSchema, RequestIdSchema } from './identity.js'

export const OFFICIAL_MEMORY_CONTRACT = 'orca-tencent-agent-memory-v1'
const Base = z.object({
  protocol: z.literal(OFFICIAL_MEMORY_CONTRACT),
  projectId: ProjectIdSchema,
  requestId: RequestIdSchema
})
export const OfficialMemoryCommandSchema = z.discriminatedUnion('action', [
  Base.extend({ action: z.literal('opt-in') }).strict(),
  Base.extend({ action: z.literal('cutover') }).strict(),
  Base.extend({ action: z.literal('rollback') }).strict(),
  Base.extend({
    action: z.literal('put-document'),
    documentId: z.string().uuid(),
    conversationId: ConversationIdSchema.optional(),
    expectedVersion: z.number().int().nonnegative(),
    title: z.string().min(1).max(200),
    markdown: z.string().min(1).max(128000)
  }).strict(),
  Base.extend({
    action: z.literal('revoke-document'),
    documentId: z.string().uuid(),
    expectedVersion: z.number().int().positive()
  }).strict(),
  Base.extend({
    action: z.literal('bind-repository'),
    repositoryUrl: z
      .string()
      .url()
      .refine((value) => {
        const url = new URL(value)
        return (
          url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.search
        )
      }),
    revision: z.string().regex(/^[a-f0-9]{40}$/)
  }).strict()
])
export const OfficialMemoryStatusInputSchema = z
  .object({ protocol: z.literal(OFFICIAL_MEMORY_CONTRACT), projectId: ProjectIdSchema })
  .strict()
export const OfficialMemoryStatusSchema = z
  .object({
    protocol: z.literal(OFFICIAL_MEMORY_CONTRACT),
    mode: z.enum(['legacy', 'backfill', 'official']),
    generation: z.number().int().positive(),
    scopes: z.array(
      z
        .object({
          conversationId: ConversationIdSchema,
          state: z.enum(['pending', 'ready', 'revoking', 'retired']),
          generation: z.number().int().positive(),
          cursor: z.number().int().nonnegative(),
          failure: z.enum(['unverified']).nullable(),
          capabilities: z
            .object({
              chatMemory: z.boolean(),
              skill: z.boolean(),
              wiki: z.boolean(),
              codeGraph: z.boolean()
            })
            .strict()
        })
        .strict()
    )
  })
  .strict()
