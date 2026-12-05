import { z } from 'zod'
import { canonicalCloneKey, ExecutionCheckoutSchema, GitRepositorySchema } from './execution.js'
import {
  ConversationIdSchema,
  PlanIdSchema,
  ProjectIdSchema,
  SubjectSchema,
  TimestampSchema,
  VersionSchema
} from './identity.js'

export const TitleSchema = z.string().trim().min(1).max(200)
export const WorkspaceRepositoriesSchema = z
  .array(GitRepositorySchema.shape.repositoryUrl)
  .max(100)
  .refine((urls) => {
    const valid = urls.filter((url) => URL.canParse(url))
    return new Set(valid.map(canonicalCloneKey)).size === urls.length
  }, 'Repository URLs must be unique')
export const ProjectSchema = z
  .object({
    id: ProjectIdSchema,
    owner: SubjectSchema,
    name: TitleSchema,
    repositories: WorkspaceRepositoriesSchema.optional(),
    checkout: ExecutionCheckoutSchema.nullish(),
    description: z.string().max(4000),
    status: z.enum(['active', 'archived']),
    revision: VersionSchema.min(1),
    changeSequence: z.number().int().nonnegative().safe().optional(),
    contextVersion: VersionSchema,
    updatedAt: TimestampSchema
  })
  .strict()
export const ConversationSchema = z
  .object({
    id: ConversationIdSchema,
    projectId: ProjectIdSchema,
    title: TitleSchema,
    threadId: z.string().min(1),
    resourceId: z.string().min(1),
    createdAt: TimestampSchema
  })
  .strict()
export const PlanSchema = z
  .object({
    id: PlanIdSchema,
    projectId: ProjectIdSchema,
    title: TitleSchema,
    currentVersion: VersionSchema.min(1),
    contextVersion: VersionSchema
  })
  .strict()
export const PageCursorSchema = z.string().min(1).max(1024).brand<'PageCursor'>()
export const PageRequestSchema = z
  .object({
    cursor: PageCursorSchema.optional(),
    limit: z.number().int().min(1).max(100).default(50)
  })
  .strict()
export type Project = z.infer<typeof ProjectSchema>
export type Conversation = z.infer<typeof ConversationSchema>
export type Plan = z.infer<typeof PlanSchema>

export function isWorkspaceAgentConversation(conversation: Conversation): boolean {
  return conversation.resourceId === `project-assistant:workspace-agent:${conversation.projectId}`
}
