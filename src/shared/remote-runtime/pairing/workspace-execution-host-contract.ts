import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const PAIRING_WORKSPACE_EXECUTION_HOST_METHOD = 'pairing.workspaceExecutionHost'

export const PairingWorkspaceExecutionHostParamsSchema = lazyZodSchema(() =>
  z
    .object({
      apiOrigin: z.string().url().max(512),
      projectId: z.string().uuid(),
      projectName: z.string().trim().min(1).max(200).optional(),
      expectedSubject: z.string().min(1).max(256)
    })
    .strict()
)

export type PairingWorkspaceExecutionHostParams = z.infer<
  typeof PairingWorkspaceExecutionHostParamsSchema
>

export const PairingWorkspaceExecutionHostCapabilitiesSchema = lazyZodSchema(() =>
  z
    .object({
      hostKind: z.enum(['desktop', 'cli']),
      dispatchProtocolV2: z.boolean(),
      agents: z.array(z.string().min(1).max(64)).max(16),
      readyRepositoryIds: z.array(z.string().uuid()).max(100)
    })
    .strict()
)

export type PairingWorkspaceExecutionHostCapabilities = z.infer<
  typeof PairingWorkspaceExecutionHostCapabilitiesSchema
>

export const PairingWorkspaceExecutionHostResultSchema = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z.object({ status: z.literal('desktop-signed-out') }).strict(),
    z.object({ status: z.literal('subject-mismatch') }).strict(),
    z.object({ status: z.literal('unavailable'), reason: z.string().max(256).optional() }).strict(),
    z
      .object({
        status: z.literal('ready'),
        hostId: z.string().uuid(),
        capabilities: PairingWorkspaceExecutionHostCapabilitiesSchema,
        readyRepositoryIds: z.array(z.string().uuid()).max(100)
      })
      .strict()
  ])
)

export type PairingWorkspaceExecutionHostResult = z.infer<
  typeof PairingWorkspaceExecutionHostResultSchema
>

export const PAIRING_WORKSPACE_DISPATCH_TARGET_METHOD = 'pairing.workspaceDispatchTarget'

export const PairingWorkspaceDispatchTargetParamsSchema = lazyZodSchema(() =>
  z
    .object({
      apiOrigin: z.string().url().max(512),
      projectId: z.string().uuid(),
      dispatchId: z.string().uuid(),
      expectedSubject: z.string().min(1).max(256)
    })
    .strict()
)

export type PairingWorkspaceDispatchTargetParams = z.infer<
  typeof PairingWorkspaceDispatchTargetParamsSchema
>

export const PairingWorkspaceDispatchTargetSchema = lazyZodSchema(() =>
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

export const PairingWorkspaceDispatchTargetResultSchema = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z.object({ status: z.literal('desktop-signed-out') }).strict(),
    z.object({ status: z.literal('subject-mismatch') }).strict(),
    z.object({ status: z.literal('unavailable'), reason: z.string().max(256).optional() }).strict(),
    z
      .object({
        status: z.literal('ready'),
        target: PairingWorkspaceDispatchTargetSchema.nullable()
      })
      .strict()
  ])
)

export type PairingWorkspaceDispatchTargetResult = z.infer<
  typeof PairingWorkspaceDispatchTargetResultSchema
>
