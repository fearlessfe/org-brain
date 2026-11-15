import { CapabilitiesSchema, CONTRACT_VERSION } from '@orca-cloud/project-assistant-contract'
import type { Pool } from 'pg'
import type { BackendConfig } from './config.js'
import { createSupabaseIdentityVerifier } from './identity/supabase-identity.js'
import { createProjectDomain } from './project-domain/project-domain.js'
import { assertProjectCanArchive } from './generation/turn-commands.js'
import { createGenerationDomain } from './generation/generation-domain.js'
import { createGenerationWorker } from './generation/generation-worker.js'
import { createContextDomain } from './project-context/context-domain.js'
import { applyContextPatch } from './project-context/context-versions.js'
import {
  assertSnapshotSources,
  persistContextSnapshot
} from './project-context/context-snapshot-store.js'
import { createPlanDomain } from './project-domain/plans.js'
import { createPlanGenerationHooks } from './project-domain/plan-generation.js'
import {
  createProjectNotifications,
  recordProjectChange
} from './project-notifications/project-changes.js'
import { createRealtimePublisher } from './project-notifications/realtime-publisher.js'
import { createMemoryBackend } from './project-memory/memory-backend.js'
import type { MemoryBackend } from './ports/memory.js'
import { createMemorySync } from './project-memory/memory-sync.js'
import { createMemorySyncWorker } from './project-memory/memory-sync-worker.js'
import { createMemoryRecall } from './project-memory/memory-recall.js'
import { createBackendGeneration } from './backend-generation.js'
import { domainResult, fail } from './project-domain/domain-error.js'
import { createWorkspaceMemorySync } from './project-memory/workspace-memory-sync.js'
import { createMemoryCoreWorkspaces } from './project-memory/memory-core-workspaces.js'
import { createAccountDirectory } from './identity/account-directory.js'
import { createMemoryPanelGateway } from './http/memory-panel-gateway.js'
import { createCloudSecrets } from './cloud-secrets/credential-domain.js'
import { createCloudSecretExecutor } from './cloud-secrets/secret-executor.js'
import { createCheckpointWorker } from './conversation-history/checkpoint-worker.js'
import { createCheckpointModel } from './conversation-history/checkpoint-model.js'
import { createHistorySync } from './project-memory/history-sync.js'

export function createProjectAssistantBackend(options: {
  pool: Pool
  config: Extract<BackendConfig, { kind: 'enabled' }>
  modelTransport?: typeof fetch
  publisherRequest?: typeof fetch
  memoryBackend?: MemoryBackend
}) {
  const { pool, config } = options
  const secretConfiguration = config.secrets
  const secrets = secretConfiguration
    ? createCloudSecrets({
        pool,
        key: secretConfiguration.key,
        serverName: secretConfiguration.serverName,
        issuer: config.identity.issuer,
        executor:
          secretConfiguration.executorUrl && secretConfiguration.executorKey
            ? createCloudSecretExecutor({
                url: secretConfiguration.executorUrl,
                key: secretConfiguration.executorKey
              })
            : undefined
      })
    : undefined
  const memoryBackend =
    options.memoryBackend ??
    (config.memory.kind === 'enabled' ? createMemoryBackend(config.memory) : undefined)
  const memory = memoryBackend?.port
  const verifier = createSupabaseIdentityVerifier(config.identity)
  const directory = config.identity.directory
    ? createAccountDirectory(config.identity.directory)
    : undefined
  if (memoryBackend?.workspaces && !directory)
    throw new Error('Workspace memory synchronization requires a trusted account directory')
  const workspaceMemory =
    memoryBackend?.workspaces && directory
      ? createWorkspaceMemorySync({
          pool,
          port: memoryBackend.workspaces,
          lookupAccount: directory
        })
      : undefined
  const panelCore =
    !options.memoryBackend &&
    config.memory.kind === 'enabled' &&
    config.memory.configuration.organizationProtocol &&
    config.memory.configuration.panelGatewayKey
      ? createMemoryCoreWorkspaces(config.memory.configuration)
      : undefined
  const memoryPanel =
    panelCore && directory
      ? createMemoryPanelGateway({
          pool,
          core: panelCore,
          directory,
          verifier,
          issuer: config.identity.issuer
        })
      : undefined
  const domain = createProjectDomain({
    pool,
    assertProjectCanArchive,
    recordChange: recordProjectChange
  })
  const context = createContextDomain({
    pool,
    recordChange: recordProjectChange,
    memoryIndexEnabled: memory !== undefined
  })
  const generation = createGenerationDomain({
    pool,
    hooks: {
      assertSnapshotSources: ({ client, claim, snapshotId }) =>
        assertSnapshotSources({ client, identity: claim.identity, snapshotId }),
      ...createPlanGenerationHooks({ recordChange: recordProjectChange }),
      recordChange: recordProjectChange,
      patchContext: ({ client, claim, expectedVersion, patch }) =>
        applyContextPatch({
          client,
          identity: claim.identity,
          projectId: claim.projectId,
          expectedVersion,
          patch,
          recordChange: recordProjectChange
        }),
      persistSnapshot: async ({ client, claim, snapshot }) => {
        await persistContextSnapshot({
          client,
          identity: claim.identity,
          snapshot,
          secretInteractions: Boolean(secrets)
        })
      }
    }
  })
  const turns =
    config.model.kind === 'enabled'
      ? generation
      : {
          ...generation,
          submitTurn: () => domainResult(async () => fail('unsupported-capability')),
          retryTurn: () => domainResult(async () => fail('unsupported-capability'))
        }
  const workers: Array<{
    name:
      | 'generation'
      | 'memory'
      | 'publisher'
      | 'memory-workspaces'
      | 'conversation-checkpoints'
      | 'discussion-history'
    run: (signal: AbortSignal) => Promise<void>
  }> = []
  if (workspaceMemory) workers.push({ name: 'memory-workspaces', run: workspaceMemory.run })
  const sync = memoryBackend
    ? createMemorySync({ pool, memory: memoryBackend.port, fitsWrite: memoryBackend.fitsWrite })
    : undefined
  const recall = memory ? createMemoryRecall({ pool, memory }) : undefined
  const runTurn = createBackendGeneration({
    pool,
    domain: generation,
    config,
    recall,
    historyRecall: memoryBackend?.history
      ? createMemoryRecall({ pool, memory: memoryBackend.history, projection: 'history' })
      : undefined,
    secrets,
    transport: options.modelTransport
  })
  if (config.model.kind === 'enabled')
    workers.push({
      name: 'generation',
      run: createGenerationWorker({
        pool,
        domain: generation,
        run: runTurn,
        issuer: config.identity.issuer
      })
    })
  if (config.model.kind === 'enabled') {
    const configuration = config.model.configuration
    workers.push({
      name: 'conversation-checkpoints',
      run: createCheckpointWorker({
        pool,
        issuer: config.identity.issuer,
        modelName: configuration.model,
        inputTokens: Math.min(
          16_000,
          (config.limits.modelWindowTokens ?? Number.MAX_SAFE_INTEGER) - 2400
        ),
        model: (conversation) =>
          createCheckpointModel({ conversation, configuration, transport: options.modelTransport })
      }).run
    })
  }
  if (sync)
    workers.push({
      name: 'memory',
      run: createMemorySyncWorker({ pool, sync, issuer: config.identity.issuer }).run
    })
  if (memoryBackend?.history)
    workers.push({
      name: 'discussion-history',
      run: createHistorySync({
        pool,
        memory: memoryBackend.history,
        issuer: config.identity.issuer
      }).run
    })
  if (config.realtime.kind === 'enabled') {
    const publisher = createRealtimePublisher({
      pool,
      config: config.realtime.configuration,
      request: options.publisherRequest
    })
    workers.push({ name: 'publisher', run: (signal) => publisher.run({ signal }) })
  }
  const capabilities = CapabilitiesSchema.parse({
    contractVersion: CONTRACT_VERSION,
    capabilitiesVersion: 1,
    model:
      config.model.kind === 'enabled'
        ? { kind: 'supported', revision: `mastra:${config.model.configuration.model}` }
        : { kind: 'unsupported', reason: 'Model is not configured' },
    memory: memoryBackend
      ? memoryBackend.capabilities.memory
      : { kind: 'unsupported', reason: 'Memory is not configured' },
    semanticRecall: memoryBackend?.capabilities.semanticRecall ?? {
      kind: 'unsupported',
      reason: 'Verified semantic retrieval is not configured'
    },
    multiUser: { kind: 'unsupported', reason: 'MVP exposes one human participant' }
  })
  return {
    domain,
    verifier,
    context,
    turns,
    plans: createPlanDomain({ pool }),
    notifications: createProjectNotifications({ pool }),
    capabilities,
    workers,
    runTurn,
    sync,
    workspaceMemory,
    memoryPanel,
    secrets
  }
}
export type ProjectAssistantBackend = ReturnType<typeof createProjectAssistantBackend>
