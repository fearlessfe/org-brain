import {
  DesktopRepositoriesParamsSchema,
  PairedRepositoriesResultSchema,
  type DesktopRepositoriesParams,
  type PairedRepositoriesResult
} from './remote-runtime/pairing/workspace-repositories-contract'
import {
  ProjectFolderRequestSchema,
  ProjectFolderStateSchema,
  type ProjectFolderRequest,
  type ProjectFolderState
} from './remote-runtime/pairing/workspace-project-folder-contract'
import type { WorkspaceRepositoryItem } from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'

// Mirrors WorkspaceRepositoryItemSchema in desktop Zod 4 to avoid mixing Zod v3/v4 instances.
export const LocalSyncRepositoryItemSchema = lazyZodSchema(() =>
  z
    .object({
      repositoryId: z.string().uuid(),
      repositoryUrl: z.string().min(1).max(2048),
      canonicalCloneKey: z.string().min(1).max(8192),
      name: z.string().trim().min(1).max(120),
      description: z.string().trim().max(1000).default(''),
      defaultBranch: z.string().trim().min(1).max(200).optional(),
      roleHint: z
        .enum(['frontend', 'backend', 'mobile', 'infra', 'docs', 'monorepo', 'other'])
        .optional()
    })
    .strict()
)

export const CloudProjectLinkModeSchema = lazyZodSchema(() =>
  z.enum(['cloud-managed', 'user-linked'])
)
export type CloudProjectLinkMode = z.infer<typeof CloudProjectLinkModeSchema>

export const CloudRepositorySyncStatusSchema = lazyZodSchema(() =>
  z.enum(['ready', 'pending-confirmation', 'unlinked', 'remote-mismatch', 'missing'])
)
export type CloudRepositorySyncStatus = z.infer<typeof CloudRepositorySyncStatusSchema>

export const CloudRepositoryBindingStateSchema = lazyZodSchema(() =>
  z
    .object({
      cloudRepositoryId: z.string().uuid(),
      repositoryUrl: z.string().min(1).max(2048),
      canonicalCloneKey: z.string().min(1).max(8192),
      localMemberId: z.string().min(1).max(256).nullable(),
      localRepoId: z.string().min(1).max(256).nullable(),
      localPath: z.string().min(1).max(4096).nullable(),
      remoteUrl: z.string().max(2048).nullable(),
      status: CloudRepositorySyncStatusSchema,
      hasHooks: z.boolean().optional(),
      hooksTrusted: z.boolean().optional()
    })
    .strict()
)
export type CloudRepositoryBindingState = z.infer<typeof CloudRepositoryBindingStateSchema>

export const LocalOnlyMemberSummarySchema = lazyZodSchema(() =>
  z
    .object({
      localMemberId: z.string().min(1).max(256),
      localRepoId: z.string().min(1).max(256).nullable(),
      displayName: z.string().min(1).max(256),
      kind: z.enum(['git', 'folder']),
      path: z.string().max(4096).nullable()
    })
    .strict()
)
export type LocalOnlyMemberSummary = z.infer<typeof LocalOnlyMemberSummarySchema>

export const ProjectLocalSyncStateSchema = lazyZodSchema(() =>
  z
    .object({
      cloudProjectId: z.string().uuid(),
      projectFolder: z.string().optional(),
      localProjectId: z.string().min(1).max(256).nullable(),
      localProjectName: z.string().max(256).nullable(),
      linkMode: CloudProjectLinkModeSchema.nullable(),
      customLocalName: z.boolean(),
      repositories: z.array(CloudRepositoryBindingStateSchema).max(100),
      localOnlyMembers: z.array(LocalOnlyMemberSummarySchema).max(200)
    })
    .strict()
)
export type ProjectLocalSyncState = z.infer<typeof ProjectLocalSyncStateSchema>

export function preserveProjectFolder(
  previous: ProjectLocalSyncState | null,
  next: ProjectLocalSyncState
) {
  if (next.projectFolder || previous?.cloudProjectId !== next.cloudProjectId) {
    return next
  }
  return { ...next, projectFolder: previous.projectFolder }
}

export const ExistingLocalProjectLinkPreviewSchema = lazyZodSchema(() =>
  z
    .object({
      localProjectId: z.string().min(1).max(256),
      displayName: z.string().min(1).max(256),
      extraMemberNames: z.array(z.string().max(256)).max(200),
      envVarNames: z.array(z.string().max(256)).max(200),
      secretNames: z.array(z.string().max(256)).max(200),
      mcpServerNames: z.array(z.string().max(256)).max(200),
      hookRepos: z.array(z.string().max(256)).max(200)
    })
    .strict()
)
export type ExistingLocalProjectLinkPreview = z.infer<typeof ExistingLocalProjectLinkPreviewSchema>

export const DesktopExecutionHostStatusSchema = lazyZodSchema(() =>
  z
    .object({
      status: z.enum(['signed-out', 'registering', 'ready', 'error']),
      revoked: z.boolean().optional(),
      hostId: z.string().uuid().nullable(),
      readyRepositoryIds: z.array(z.string().uuid()).max(100),
      dispatchProtocolV2: z.boolean(),
      lastHeartbeatAt: z.string().nullable(),
      error: z.string().max(512).nullable()
    })
    .strict()
)
export type DesktopExecutionHostStatus = z.infer<typeof DesktopExecutionHostStatusSchema>

export const LocalDispatchResolvedTargetSchema = lazyZodSchema(() =>
  z
    .object({
      dispatchId: z.string().uuid(),
      worktreeId: z.string().min(1).max(512),
      sessionId: z.string().min(1).max(256).nullable(),
      ptyId: z.string().min(1).max(1024).nullable().optional(),
      branchName: z.string().max(256).nullable(),
      worktreeName: z.string().min(1).max(256),
      action: z.enum(['inspect', 'modify'])
    })
    .strict()
)
export type LocalDispatchResolvedTarget = z.infer<typeof LocalDispatchResolvedTargetSchema>

export const LocalSyncOperationSchemas = {
  manageRepositories: {
    input: DesktopRepositoriesParamsSchema,
    output: PairedRepositoriesResultSchema
  },
  projectFolder: { input: ProjectFolderRequestSchema, output: ProjectFolderStateSchema },
  getState: {
    input: lazyZodSchema(() => z.object({ cloudProjectId: z.string().uuid() }).strict()),
    output: ProjectLocalSyncStateSchema
  },
  syncProject: {
    input: lazyZodSchema(() =>
      z
        .object({
          cloudProjectId: z.string().uuid(),
          cloudProjectName: z.string().trim().min(1).max(200),
          items: z.array(LocalSyncRepositoryItemSchema).max(100)
        })
        .strict()
    ),
    output: ProjectLocalSyncStateSchema
  },
  previewExistingProjectLink: {
    input: lazyZodSchema(() => z.object({ localProjectId: z.string().min(1).max(256) }).strict()),
    output: ExistingLocalProjectLinkPreviewSchema
  },
  linkExistingProject: {
    input: lazyZodSchema(() =>
      z
        .object({
          cloudProjectId: z.string().uuid(),
          localProjectId: z.string().min(1).max(256),
          confirmTrustTransfer: z.literal(true)
        })
        .strict()
    ),
    output: ProjectLocalSyncStateSchema
  },
  bindRepository: {
    input: lazyZodSchema(() =>
      z
        .object({
          cloudProjectId: z.string().uuid(),
          cloudRepositoryId: z.string().uuid(),
          localRepoId: z.string().min(1).max(256)
        })
        .strict()
    ),
    output: ProjectLocalSyncStateSchema
  },
  unbindRepository: {
    input: lazyZodSchema(() =>
      z
        .object({
          cloudProjectId: z.string().uuid(),
          cloudRepositoryId: z.string().uuid()
        })
        .strict()
    ),
    output: ProjectLocalSyncStateSchema
  },
  confirmRepository: {
    input: lazyZodSchema(() =>
      z
        .object({
          cloudProjectId: z.string().uuid(),
          cloudRepositoryId: z.string().uuid()
        })
        .strict()
    ),
    output: ProjectLocalSyncStateSchema
  },
  trustRepositoryHooks: {
    input: lazyZodSchema(() =>
      z
        .object({
          cloudProjectId: z.string().uuid(),
          cloudRepositoryId: z.string().uuid(),
          trusted: z.boolean()
        })
        .strict()
    ),
    output: ProjectLocalSyncStateSchema
  },
  getHostStatus: {
    input: lazyZodSchema(() => z.object({ cloudProjectId: z.string().uuid() }).strict()),
    output: DesktopExecutionHostStatusSchema
  },
  reenableHost: {
    input: lazyZodSchema(() => z.object({ cloudProjectId: z.string().uuid() }).strict()),
    output: DesktopExecutionHostStatusSchema
  },
  resolveDispatchTarget: {
    input: lazyZodSchema(() =>
      z
        .object({
          cloudProjectId: z.string().uuid(),
          dispatchId: z.string().uuid()
        })
        .strict()
    ),
    output: lazyZodSchema(() => LocalDispatchResolvedTargetSchema.nullable())
  }
} as const

export type LocalSyncOperation = keyof typeof LocalSyncOperationSchemas
export type LocalSyncBridge = {
  manageRepositories(input: DesktopRepositoriesParams): Promise<PairedRepositoriesResult>
  projectFolder(input: ProjectFolderRequest): Promise<ProjectFolderState>
  getState(input: { cloudProjectId: string }): Promise<ProjectLocalSyncState>
  syncProject(input: {
    cloudProjectId: string
    cloudProjectName: string
    items: WorkspaceRepositoryItem[]
  }): Promise<ProjectLocalSyncState>
  previewExistingProjectLink(input: {
    localProjectId: string
  }): Promise<ExistingLocalProjectLinkPreview>
  linkExistingProject(input: {
    cloudProjectId: string
    localProjectId: string
    confirmTrustTransfer: true
  }): Promise<ProjectLocalSyncState>
  bindRepository(input: {
    cloudProjectId: string
    cloudRepositoryId: string
    localRepoId: string
  }): Promise<ProjectLocalSyncState>
  unbindRepository(input: {
    cloudProjectId: string
    cloudRepositoryId: string
  }): Promise<ProjectLocalSyncState>
  confirmRepository(input: {
    cloudProjectId: string
    cloudRepositoryId: string
  }): Promise<ProjectLocalSyncState>
  trustRepositoryHooks(input: {
    cloudProjectId: string
    cloudRepositoryId: string
    trusted: boolean
  }): Promise<ProjectLocalSyncState>
  getHostStatus(input: { cloudProjectId: string }): Promise<DesktopExecutionHostStatus>
  reenableHost(input: { cloudProjectId: string }): Promise<DesktopExecutionHostStatus>
  resolveDispatchTarget(input: {
    cloudProjectId: string
    dispatchId: string
  }): Promise<LocalDispatchResolvedTarget | null>
}
