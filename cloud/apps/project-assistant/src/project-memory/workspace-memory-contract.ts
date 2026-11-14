import { ProjectIdSchema, SubjectSchema } from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'

export const WorkspaceMemoryAccountSchema = z.object({
  displayName: z.string().max(200),
  status: z.enum(['active', 'inactive']),
  checkedAt: z.string().datetime().optional()
})

export const WorkspaceMemorySnapshotSchema = z
  .object({
    protocol: z.literal('orca-workspace-v1'),
    projectId: ProjectIdSchema,
    name: z.string().min(1).max(200),
    description: z.string().max(4000),
    status: z.enum(['active', 'archived']),
    ownerSubject: SubjectSchema,
    revision: z.coerce.number().int().positive().safe(),
    members: z.array(
      z.object({
        subject: SubjectSchema,
        role: z.enum(['owner', 'member']),
        status: z.enum(['active', 'revoked']),
        displayName: z.string().max(200),
        accountStatus: z.enum(['active', 'inactive']),
        accountCheckedAt: z.string().datetime().optional()
      })
    )
  })
  .strict()

export type WorkspaceMemorySnapshot = z.infer<typeof WorkspaceMemorySnapshotSchema>
export type WorkspaceMemoryAccount = z.infer<typeof WorkspaceMemoryAccountSchema>
export type WorkspaceMemoryPort = {
  reconcile(snapshot: WorkspaceMemorySnapshot, signal: AbortSignal): Promise<void>
}
