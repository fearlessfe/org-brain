import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const PAIRING_WORKSPACE_EXECUTION_HOST_METHOD = 'pairing.workspaceExecutionHost'

export const PairingWorkspaceExecutionHostParamsSchema = lazyZodSchema(() =>
  z
    .object({
      apiOrigin: z.string().url().max(512),
      projectId: z.string().uuid(),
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
