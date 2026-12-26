import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const PAIRING_WORKSPACE_PROJECT_FOLDER_METHOD = 'pairing.workspaceProjectFolder'

const folderPath = () => z.string().min(1).max(4096)

export const ProjectFolderRequestSchema = lazyZodSchema(() =>
  z
    .object({
      projectId: z.string().uuid(),
      projectName: z.string().trim().min(1).max(200),
      expectedSubject: z.string().min(1).max(256),
      change: z
        .object({
          expectedPath: folderPath(),
          path: folderPath().nullable()
        })
        .strict()
        .optional()
    })
    .strict()
)

export const ProjectFolderStateSchema = lazyZodSchema(() =>
  z
    .object({
      path: folderPath(),
      defaultPath: folderPath(),
      available: z.boolean()
    })
    .strict()
)

export type ProjectFolderRequest = z.infer<typeof ProjectFolderRequestSchema>
export type ProjectFolderState = z.infer<typeof ProjectFolderStateSchema>

export const PairingWorkspaceProjectFolderParamsSchema = lazyZodSchema(() =>
  ProjectFolderRequestSchema.extend({
    apiOrigin: z.string().url().max(512),
    browse: z
      .object({
        path: folderPath().optional(),
        offset: z.number().int().nonnegative()
      })
      .strict()
      .optional()
  }).refine((input) => !(input.browse && input.change))
)

export const PairingWorkspaceProjectFolderResultSchema = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z.object({ status: z.literal('desktop-signed-out') }),
    z.object({ status: z.literal('subject-mismatch') }),
    z.object({ status: z.literal('unavailable') }),
    z.object({ status: z.literal('folder-error') }),
    z.object({ status: z.literal('ready'), folder: ProjectFolderStateSchema }),
    z.object({
      status: z.literal('listing'),
      path: folderPath(),
      parent: folderPath().nullable(),
      directories: z.array(z.object({ name: z.string(), path: folderPath() })).max(50),
      more: z.boolean()
    })
  ])
)

export type PairingWorkspaceProjectFolderParams = z.infer<
  typeof PairingWorkspaceProjectFolderParamsSchema
>
export type PairingWorkspaceProjectFolderResult = z.infer<
  typeof PairingWorkspaceProjectFolderResultSchema
>
