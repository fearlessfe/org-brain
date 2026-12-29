import { z } from 'zod'
import { ContextCategorySchema, ContextEntrySchema } from './context.js'
import { ProjectIdSchema, VersionSchema } from './identity.js'
import { PageCursorSchema, TitleSchema } from './project.js'

const VisibleMemoryItemSchema = z
  .object({
    projectId: ProjectIdSchema,
    projectName: TitleSchema,
    version: VersionSchema,
    entry: ContextEntrySchema
  })
  .strict()

export const VisibleMemoryOperations = {
  searchVisibleMemory: {
    input: z
      .object({
        query: z
          .string()
          .trim()
          .max(256)
          .refine((value) => !value.includes('\0')),
        projectId: ProjectIdSchema.optional(),
        category: ContextCategorySchema.optional(),
        cursor: PageCursorSchema.optional(),
        limit: z.number().int().min(1).max(50).default(20)
      })
      .strict(),
    output: z
      .object({
        items: z.array(VisibleMemoryItemSchema).max(50),
        nextCursor: PageCursorSchema.nullable()
      })
      .strict()
  }
} as const

export type VisibleMemoryItem = z.infer<typeof VisibleMemoryItemSchema>
export type VisibleMemoryInput = z.input<typeof VisibleMemoryOperations.searchVisibleMemory.input>
export type VisibleMemoryPage = z.infer<typeof VisibleMemoryOperations.searchVisibleMemory.output>
