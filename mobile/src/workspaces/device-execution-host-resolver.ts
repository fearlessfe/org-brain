import type {
  OperationOutput,
  ProjectAssistantBridge,
  ProjectId
} from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'
import {
  PAIRING_WORKSPACE_DISPATCH_TARGET_METHOD,
  PAIRING_WORKSPACE_EXECUTION_HOST_METHOD
} from '../../../src/shared/remote-runtime/pairing/workspace-execution-host-contract'
import type { Translate } from '../i18n/mobile-i18n'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import { isMobileMethodUnavailableError } from '../transport/rpc/mobile-method-unavailable'
import type { UnvalidatedRpcRequestPort } from '../transport/rpc/unvalidated-rpc-request-port'

const workspaceExecutionHostCapabilitiesSchema = z.object({
  hostKind: z.enum(['desktop', 'cli']),
  dispatchProtocolV2: z.boolean(),
  agents: z.array(z.string().min(1).max(64)).max(16),
  readyRepositoryIds: z.array(z.string().uuid()).max(100)
})

const workspaceExecutionHostResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('desktop-signed-out') }),
  z.object({ status: z.literal('subject-mismatch') }),
  z.object({ status: z.literal('unavailable'), reason: z.string().max(256).optional() }),
  z.object({
    status: z.literal('ready'),
    hostId: z.string().uuid(),
    capabilities: workspaceExecutionHostCapabilitiesSchema,
    readyRepositoryIds: z.array(z.string().uuid()).max(100)
  })
])

const workspaceExecutionHost = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'pairing.workspace-execution-host',
    method: PAIRING_WORKSPACE_EXECUTION_HOST_METHOD,
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('workspace-execution-host', workspaceExecutionHostResultSchema)
  })
)

const workspaceDispatchTargetSchema = z.object({
  dispatchId: z.string().uuid(),
  worktreeId: z.string().min(1).max(512),
  sessionId: z.string().min(1).max(256).nullable(),
  branchName: z.string().max(256).nullable(),
  worktreeName: z.string().min(1).max(256),
  action: z.enum(['inspect', 'modify'])
})

const workspaceDispatchTargetResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('desktop-signed-out') }),
  z.object({ status: z.literal('subject-mismatch') }),
  z.object({ status: z.literal('unavailable'), reason: z.string().max(256).optional() }),
  z.object({
    status: z.literal('ready'),
    target: workspaceDispatchTargetSchema.nullable()
  })
])

const workspaceDispatchTarget = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'pairing.workspace-dispatch-target',
    method: PAIRING_WORKSPACE_DISPATCH_TARGET_METHOD,
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('workspace-dispatch-target', workspaceDispatchTargetResultSchema)
  })
)

export type DeviceWorkspaceDispatchTarget = z.infer<typeof workspaceDispatchTargetSchema>

export class WorkspaceDeviceAccountError extends Error {
  readonly code: 'desktop-signed-out' | 'subject-mismatch'
  constructor(code: 'desktop-signed-out' | 'subject-mismatch', message: string) {
    super(message)
    this.name = 'WorkspaceDeviceAccountError'
    this.code = code
  }
}

export type DeviceExecutionHost = OperationOutput<'listExecutionHosts'>['hosts'][number]

const CLOUD_HOST_CAPABILITY_ATTEMPTS = [
  {
    includeCapabilities: true,
    includeRework: true,
    includeProtocolCapabilities: true
  },
  {
    includeCapabilities: true,
    includeRework: true
  },
  { includeCapabilities: true },
  {}
] as const

async function listCloudHostsForDesktop(
  bridge: ProjectAssistantBridge,
  projectId: ProjectId,
  t: Translate
): Promise<readonly DeviceExecutionHost[]> {
  for (const flags of CLOUD_HOST_CAPABILITY_ATTEMPTS) {
    const result = await bridge.listExecutionHosts({ projectId, ...flags })
    if (result.kind === 'ok') {
      return result.value.hosts
    }
    if (result.error.code !== 'invalid-input') {
      throw new Error(result.error.message)
    }
  }
  throw new Error(
    t(
      'home.workspaceDeviceCliUnavailable',
      'This workspace service cannot run a local agent on the selected computer.'
    )
  )
}

export async function resolveDeviceExecutionHosts({
  client,
  bridge,
  projectId,
  expectedSubject,
  apiOrigin,
  t
}: {
  client: UnvalidatedRpcRequestPort
  bridge: ProjectAssistantBridge
  projectId: ProjectId
  expectedSubject: string
  apiOrigin?: string
  t: Translate
}): Promise<DeviceExecutionHost[]> {
  if (!expectedSubject || !apiOrigin) {
    throw new Error(
      t(
        'home.workspaceDeviceCliUnavailable',
        'This workspace service cannot run a local agent on the selected computer.'
      )
    )
  }
  const reply = await workspaceExecutionHost.request(
    client,
    { apiOrigin, projectId, expectedSubject },
    { failWhenDisconnected: true }
  )
  if (!reply.ok && isMobileMethodUnavailableError(reply.error.code, reply.error.message)) {
    throw new Error(
      t('home.workspaceDeviceUpdate', 'Update Orca on this computer to run its workspace agents.')
    )
  }
  const desktopHost = workspaceExecutionHost.interpret(reply)
  switch (desktopHost.status) {
    case 'desktop-signed-out':
      throw new WorkspaceDeviceAccountError(
        'desktop-signed-out',
        t(
          'home.workspaceDeviceSignedOut',
          'Sign in to Project Assistant on this paired computer to run a local agent.'
        )
      )
    case 'subject-mismatch':
      throw new WorkspaceDeviceAccountError(
        'subject-mismatch',
        t(
          'home.workspaceDeviceAccountMismatch',
          'This phone and the paired computer are signed in to different accounts. Sign in with the same account on both devices to run a local agent.'
        )
      )
    case 'unavailable':
      return []
    case 'ready': {
      const hosts = await listCloudHostsForDesktop(bridge, projectId, t)
      const matched = hosts.find((host) => host.id === desktopHost.hostId)
      return matched ? [matched] : []
    }
  }
}

export async function resolveDeviceWorkspaceDispatchTarget({
  client,
  projectId,
  dispatchId,
  expectedSubject,
  apiOrigin
}: {
  client: UnvalidatedRpcRequestPort
  projectId: ProjectId
  dispatchId: string
  expectedSubject: string
  apiOrigin?: string
}): Promise<DeviceWorkspaceDispatchTarget | null> {
  if (!expectedSubject || !apiOrigin) {
    return null
  }
  const reply = await workspaceDispatchTarget.request(
    client,
    { apiOrigin, projectId, dispatchId, expectedSubject },
    { failWhenDisconnected: true }
  )
  if (!reply.ok) {
    return null
  }
  const parsed = workspaceDispatchTarget.interpret(reply)
  return parsed.status === 'ready' ? parsed.target : null
}
