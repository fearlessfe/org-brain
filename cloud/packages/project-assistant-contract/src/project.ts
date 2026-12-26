import { z } from 'zod'
import { canonicalCloneKey, ExecutionCheckoutSchema, GitRepositorySchema } from './execution.js'
import {
  ConversationIdSchema,
  InvitationIdSchema,
  MemberEmailSchema,
  MemberSchema,
  PlanIdSchema,
  ProjectIdSchema,
  ProjectInvitationRoleSchema,
  ProjectMemberRoleSchema,
  RequestIdSchema,
  SubjectSchema,
  TimestampSchema,
  VersionSchema
} from './identity.js'

export const TitleSchema = z.string().trim().min(1).max(200)
export const WorkspaceRepositoryRoleHintSchema = z.enum([
  'frontend',
  'backend',
  'mobile',
  'infra',
  'docs',
  'monorepo',
  'other'
])
export type WorkspaceRepositoryRoleHint = z.infer<typeof WorkspaceRepositoryRoleHintSchema>

// Desktop materialization feeds this to git; reject option-like or invalid ref names.
const DefaultBranchSchema = z.string().trim().max(200).pipe(GitRepositorySchema.shape.branch)

export function deriveRepositoryName(repositoryUrl: string): string {
  try {
    const parsed = new URL(repositoryUrl.replace(/^git@([\w.-]+):(.+)$/, 'ssh://git@$1/$2'))
    const segment = parsed.pathname
      .replace(/\/+$/, '')
      .split('/')
      .pop()
      ?.replace(/\.git$/, '')
      .trim()
    if (segment) return segment.slice(0, 120)
  } catch {
    /* Fall back to canonical key below. */
  }
  return canonicalCloneKey(repositoryUrl).slice(0, 120)
}

// Local checkouts without an origin have an opaque project-scoped identity, never a clone URL.
const WorkspaceRepositoryLocation = z.union([
  GitRepositorySchema.shape.repositoryUrl,
  z.string().regex(/^local-git:\/\/[a-f0-9]{64}$/)
])

export const WorkspaceRepositoryItemSchema = z
  .object({
    repositoryId: z.string().uuid(),
    repositoryUrl: WorkspaceRepositoryLocation,
    canonicalCloneKey: z.string().min(1).max(8192),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(1000).default(''),
    defaultBranch: DefaultBranchSchema.optional(),
    roleHint: WorkspaceRepositoryRoleHintSchema.optional()
  })
  .strict()
export type WorkspaceRepositoryItem = z.infer<typeof WorkspaceRepositoryItemSchema>

export const WorkspaceRepositoryItemInputSchema = z
  .object({
    repositoryId: z.string().uuid().optional(),
    repositoryUrl: WorkspaceRepositoryLocation,
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(1000).default(''),
    defaultBranch: DefaultBranchSchema.optional(),
    roleHint: WorkspaceRepositoryRoleHintSchema.optional()
  })
  .strict()
export type WorkspaceRepositoryItemInput = z.input<typeof WorkspaceRepositoryItemInputSchema>

export const WorkspaceRepositoryItemsSchema = z
  .array(WorkspaceRepositoryItemSchema)
  .max(100)
  .refine(
    (items) => new Set(items.map((item) => item.repositoryId)).size === items.length,
    'Repository IDs must be unique'
  )
  .refine(
    (items) => new Set(items.map((item) => item.canonicalCloneKey)).size === items.length,
    'Repository canonical keys must be unique'
  )

export const WorkspaceRepositoryItemInputsSchema = z
  .array(WorkspaceRepositoryItemInputSchema)
  .max(100)
  .refine((items) => {
    const ids = items.map((item) => item.repositoryId).filter((id): id is string => Boolean(id))
    return new Set(ids).size === ids.length
  }, 'Repository IDs must be unique')
  .refine((items) => {
    const valid = items.filter((item) => URL.canParse(item.repositoryUrl))
    return new Set(valid.map((item) => canonicalCloneKey(item.repositoryUrl))).size === items.length
  }, 'Repository URLs must be unique')

export const WorkspaceRepositoriesSchema = z
  .array(WorkspaceRepositoryLocation)
  .max(100)
  .refine((urls) => {
    const valid = urls.filter((url) => URL.canParse(url))
    return new Set(valid.map(canonicalCloneKey)).size === urls.length
  }, 'Repository URLs must be unique')

export const WorkspaceRepositorySuggestionSchema = z
  .object({
    repositoryUrl: GitRepositorySchema.shape.repositoryUrl,
    name: z.string().trim().min(1).max(120).optional(),
    defaultBranch: DefaultBranchSchema.optional(),
    roleHint: WorkspaceRepositoryRoleHintSchema.optional(),
    reason: z.string().trim().min(1).max(200).optional()
  })
  .strict()
export type WorkspaceRepositorySuggestion = z.infer<typeof WorkspaceRepositorySuggestionSchema>

export const SuggestWorkspaceRepositoriesToolInputSchema = z
  .object({
    repositories: z
      .array(
        z
          .object({
            repositoryUrl: z.string().trim().min(1).max(2048),
            name: z.string().trim().min(1).max(120).optional(),
            defaultBranch: z.string().trim().min(1).max(200).optional(),
            roleHint: WorkspaceRepositoryRoleHintSchema.optional(),
            reason: z.string().trim().min(1).max(200).optional()
          })
          .strict()
      )
      .min(1)
      .max(20)
  })
  .strict()
export type SuggestWorkspaceRepositoriesToolInput = z.infer<
  typeof SuggestWorkspaceRepositoriesToolInputSchema
>

export const SuggestWorkspaceRepositoriesToolResultSchema = z
  .object({
    kind: z.literal('workspace-repository-suggestions'),
    repositories: z.array(WorkspaceRepositorySuggestionSchema).max(20)
  })
  .strict()
export type SuggestWorkspaceRepositoriesToolResult = z.infer<
  typeof SuggestWorkspaceRepositoriesToolResultSchema
>
export const ProjectSchema = z
  .object({
    id: ProjectIdSchema,
    owner: SubjectSchema,
    name: TitleSchema,
    repositories: WorkspaceRepositoriesSchema.optional(),
    checkout: ExecutionCheckoutSchema.nullish(),
    description: z.string().max(4000),
    status: z.enum(['active', 'archived']),
    memberRole: ProjectMemberRoleSchema.optional(),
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

export const ProjectInvitationKindSchema = z.enum(['email', 'token'])
export type ProjectInvitationKind = z.infer<typeof ProjectInvitationKindSchema>

export const ProjectInvitationTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('email'), email: MemberEmailSchema }).strict(),
  z
    .object({
      kind: z.literal('token'),
      maxUses: z.number().int().min(1).max(100).default(1)
    })
    .strict()
])
export type ProjectInvitationTarget = z.input<typeof ProjectInvitationTargetSchema>

export const ProjectInvitationSchema = z
  .object({
    id: InvitationIdSchema,
    projectId: ProjectIdSchema,
    kind: ProjectInvitationKindSchema,
    email: MemberEmailSchema.nullable(),
    role: ProjectInvitationRoleSchema,
    conversationIds: z.array(ConversationIdSchema).max(20),
    maxUses: z.number().int().min(1).max(100),
    usedCount: z.number().int().nonnegative(),
    expiresAt: TimestampSchema,
    createdBy: SubjectSchema,
    createdAt: TimestampSchema,
    revokedAt: TimestampSchema.nullable()
  })
  .strict()
export type ProjectInvitation = z.infer<typeof ProjectInvitationSchema>

const projectScope = z.object({ projectId: ProjectIdSchema }).strict()
const memberLabels = z.record(z.string().uuid(), z.string().min(1).max(512)).optional()

export const ProjectMemberOperations = {
  listProjectMembers: {
    input: projectScope.extend({ includeRevoked: z.boolean().optional() }).strict(),
    output: z
      .object({
        projectId: ProjectIdSchema,
        owner: SubjectSchema,
        myRole: ProjectMemberRoleSchema,
        members: z.array(MemberSchema),
        memberLabels
      })
      .strict()
  },
  updateProjectMemberRole: {
    input: projectScope
      .extend({
        requestId: RequestIdSchema,
        subject: SubjectSchema,
        role: ProjectInvitationRoleSchema
      })
      .strict(),
    output: z.object({ member: MemberSchema }).strict()
  },
  removeProjectMember: {
    input: projectScope
      .extend({
        requestId: RequestIdSchema,
        subject: SubjectSchema
      })
      .strict(),
    output: z
      .object({
        projectId: ProjectIdSchema,
        subject: SubjectSchema,
        revoked: z.literal(true)
      })
      .strict()
  },
  createProjectInvitation: {
    input: projectScope
      .extend({
        requestId: RequestIdSchema,
        target: ProjectInvitationTargetSchema,
        role: ProjectInvitationRoleSchema.default('member'),
        conversationIds: z.array(ConversationIdSchema).max(20).optional(),
        expiresInSeconds: z
          .number()
          .int()
          .min(60)
          .max(30 * 24 * 60 * 60)
          .default(7 * 24 * 60 * 60)
      })
      .strict(),
    output: z
      .object({
        invitation: ProjectInvitationSchema,
        token: z.string().min(16).max(256)
      })
      .strict()
  },
  listProjectInvitations: {
    input: projectScope.extend({ includeInactive: z.boolean().optional() }).strict(),
    output: z
      .object({
        projectId: ProjectIdSchema,
        items: z.array(ProjectInvitationSchema)
      })
      .strict()
  },
  revokeProjectInvitation: {
    input: projectScope
      .extend({
        invitationId: InvitationIdSchema,
        requestId: RequestIdSchema
      })
      .strict(),
    output: z.object({ invitation: ProjectInvitationSchema }).strict()
  },
  acceptProjectInvitation: {
    input: z
      .object({
        token: z.string().trim().min(16).max(256),
        requestId: RequestIdSchema
      })
      .strict(),
    output: z
      .object({
        project: ProjectSchema,
        role: ProjectMemberRoleSchema,
        conversationIds: z.array(ConversationIdSchema).max(20)
      })
      .strict()
  },
  listProjectRoomMembers: {
    input: projectScope.extend({ conversationId: ConversationIdSchema }).strict(),
    output: z
      .object({
        projectId: ProjectIdSchema,
        conversationId: ConversationIdSchema,
        members: z.array(SubjectSchema),
        memberLabels
      })
      .strict()
  },
  revokeProjectRoomAccess: {
    input: projectScope
      .extend({
        conversationId: ConversationIdSchema,
        subject: SubjectSchema,
        requestId: RequestIdSchema
      })
      .strict(),
    output: z.object({ ok: z.literal(true) }).strict()
  }
} as const
