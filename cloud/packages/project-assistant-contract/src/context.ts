import { z } from 'zod'
import {
  EntryIdSchema,
  MessageIdSchema,
  PlanIdSchema,
  ProjectIdSchema,
  ProposalIdSchema,
  SubjectSchema,
  TimestampSchema,
  TurnIdSchema,
  VersionSchema
} from './identity.js'

export const ContextCategorySchema = z.enum([
  'goal',
  'background',
  'constraint',
  'decision',
  'open-question'
])
export const ContextSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('message'), messageId: MessageIdSchema }).strict(),
  z.object({ kind: z.literal('manual') }).strict(),
  z
    .object({
      kind: z.literal('plan'),
      planId: PlanIdSchema,
      version: VersionSchema.min(1),
      section: z.string().min(1).max(512)
    })
    .strict()
])
export const ContextTextSchema = z.string().min(1).max(48_000)
export const ContextEntrySchema = z
  .object({
    id: EntryIdSchema,
    category: ContextCategorySchema,
    text: ContextTextSchema,
    source: ContextSourceSchema
  })
  .strict()
export const ContextPatchOperationSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('add'),
      category: ContextCategorySchema,
      text: ContextTextSchema,
      source: ContextSourceSchema
    })
    .strict(),
  z
    .object({
      kind: z.literal('replace'),
      entryId: EntryIdSchema,
      text: ContextTextSchema,
      source: ContextSourceSchema
    })
    .strict(),
  z
    .object({ kind: z.literal('remove'), entryId: EntryIdSchema, source: ContextSourceSchema })
    .strict()
])
export const ContextPatchSchema = z.array(ContextPatchOperationSchema).min(1).max(100)
export const ContextVersionSchema = z
  .object({
    projectId: ProjectIdSchema,
    version: VersionSchema,
    entries: z.array(ContextEntrySchema).max(500),
    actor: SubjectSchema,
    createdAt: TimestampSchema,
    change: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('initial') }).strict(),
      z.object({ kind: z.literal('patch'), operations: ContextPatchSchema }).strict(),
      z.object({ kind: z.literal('restore'), fromVersion: VersionSchema }).strict()
    ])
  })
  .strict()
export const ContextProposalSchema = z
  .object({
    id: ProposalIdSchema,
    projectId: ProjectIdSchema,
    turnId: TurnIdSchema,
    messageId: MessageIdSchema,
    baseVersion: VersionSchema,
    patch: ContextPatchSchema,
    status: z.enum(['pending', 'accepted', 'rejected', 'conflicted'])
  })
  .strict()
export type ContextSource = z.infer<typeof ContextSourceSchema>
export type ContextPatch = z.infer<typeof ContextPatchSchema>
export type ContextVersion = z.infer<typeof ContextVersionSchema>
export type ContextEntry = z.infer<typeof ContextEntrySchema>
export type ContextProposal = z.infer<typeof ContextProposalSchema>
