import { createOfficeConnectors } from './office-connectors/service.js'
import { createPersonalConnectors } from './personal-connectors/service.js'
import { createProjectDeliverableDomain } from './deliverables/project-deliverables.js'
import { createLocalDeliverableObjectStorage } from './deliverables/local-object-storage.js'
import { createS3DeliverableObjectStorage } from './deliverables/s3-object-storage.js'
import { createLocalDeliverableObjectRoutes } from './deliverables/local-object-routes.js'
import { setTimeout as delay } from 'node:timers/promises'
import { createLocalDispatchMcpContext } from './project-domain/local-dispatch-mcp-context.js'
import { createProjectExecution } from './project-domain/project-execution.js'
import { createContributionDraftWorker } from './project-domain/contribution-draft-worker.js'
import { createContributionDomain } from './project-domain/contribution-review.js'
import { createCodeGraphWorker } from './official-memory/code-graph-bindings.js'
import { memoryPanelUrl } from './official-memory/code-graph-panel.js'
import { createUserRequestStore } from './user-requests/request-store.js'
import { createUserRequests } from './user-requests/user-requests.js'
import { createOfficialServiceClient } from './official-memory/service-client.js'
import { createOfficialMemoryControl } from './official-memory/control.js'
import {
  CapabilitiesSchema,
  CONTRACT_VERSION,
  LOCAL_DISPATCH_REVISION,
  MESSAGE_IMAGES_REVISION,
  PI_ROOM_CHAT_REVISION,
  ROOM_CLI_REVISION
} from '@orca-cloud/project-assistant-contract'
import type { Pool } from 'pg'
import type { BackendConfig } from './config.js'
import { createSupabaseIdentityVerifier } from './identity/supabase-identity.js'
import { createProjectDomain } from './project-domain/project-domain.js'
import { assertProjectCanArchive } from './generation/turn-commands.js'
import { createGenerationDomain } from './generation/generation-domain.js'
import { createGenerationWorker } from './generation/generation-worker.js'
import { createVisibleMemory } from './visible-memory/index.js'
import { createContextDomain } from './project-context/context-domain.js'
import { applyContextPatch } from './project-context/context-versions.js'
import {
  assertSnapshotSources,
  persistContextSnapshot
} from './project-context/context-snapshot-store.js'
import { createExecutionContext } from './project-domain/execution-context.js'
import { createPersonalWork } from './personal-work/index.js'
import { createPlanWorkDomain } from './project-domain/plan-work.js'
import { createPlanDomain } from './project-domain/plans.js'
import { createPlanGenerationHooks } from './project-domain/plan-generation.js'
import {
  createProjectNotifications,
  recordProjectChange
} from './project-notifications/project-changes.js'
import { createRealtimePublisher } from './project-notifications/realtime-publisher.js'
import { createBackendGeneration } from './backend-generation.js'
import { domainTransaction } from './postgres/domain-transaction.js'
import { domainResult, fail } from './project-domain/domain-error.js'
import { createCloudSecrets } from './cloud-secrets/credential-domain.js'
import { createCloudSecretExecutor } from './cloud-secrets/secret-executor.js'
import { createCheckpointWorker } from './conversation-history/checkpoint-worker.js'
import {
  convergeTimedOutRevokedDispatches,
  expireStaleDispatchLeasesToRecoveryPending
} from './project-domain/local-dispatches.js'
import { createCheckpointModel } from './conversation-history/checkpoint-model.js'

export function createProjectAssistantBackend(options: {
  pool: Pool
  config: Extract<BackendConfig, { kind: 'enabled' }>
  modelTransport?: typeof fetch
  publisherRequest?: typeof fetch
}) {
  const { pool, config } = options
  const deliverableStorage =
    config.deliverableStorage?.kind === 'local'
      ? createLocalDeliverableObjectStorage(config.deliverableStorage)
      : config.deliverableStorage?.kind === 's3'
        ? createS3DeliverableObjectStorage(config.deliverableStorage)
        : undefined
  const secretConfiguration = config.secrets
  const requestServerName =
    secretConfiguration?.serverName ?? new URL(config.identity.issuer).hostname
  const requestStore = createUserRequestStore({
    pool,
    issuer: config.identity.issuer,
    serverName: requestServerName
  })
  const userRequests = createUserRequests({
    store: requestStore,
    serverName: requestServerName,
    credentials: Boolean(secretConfiguration),
    credentialUse: Boolean(secretConfiguration?.executorUrl && secretConfiguration.executorKey)
  })
  const secrets = secretConfiguration
    ? createCloudSecrets({
        pool,
        requests: requestStore,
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
  const officialServices = config.officialMemory
    ? createOfficialServiceClient(config.officialMemory)
    : undefined
  const panelUrl = config.officialMemory && memoryPanelUrl(config.officialMemory)
  const officialControl = officialServices
    ? createOfficialMemoryControl({
        pool,
        codeGraph: Boolean(panelUrl && config.model.kind === 'enabled')
      })
    : undefined
  const verifier = createSupabaseIdentityVerifier(config.identity)
  const domain = createProjectDomain({
    pool,
    assertProjectCanArchive,
    recordChange: recordProjectChange,
    directory: verifier.directory,
    multiMemberExecutionEnabled: config.multiMemberExecutionEnabled
  })
  const context = createContextDomain({
    pool,
    recordChange: recordProjectChange,
    memoryEnabled: officialServices !== undefined
  })
  const generation = createGenerationDomain({
    pool,
    hooks: {
      piChatEnabled: Boolean(config.piChatDirectory),
      multiMemberExecutionEnabled: config.multiMemberExecutionEnabled,
      assertSnapshotSources: async ({ client, claim, snapshotId }) => {
        await assertSnapshotSources({ client, identity: claim.identity, snapshotId })
      },
      ...createPlanGenerationHooks({ recordChange: recordProjectChange }),
      recordChange: recordProjectChange,
      patchContext: ({ client, claim, conversationId, expectedVersion, patch }) =>
        applyContextPatch({
          client,
          conversationId,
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
      | 'contribution-drafts'
      | 'generation'
      | 'publisher'
      | 'conversation-checkpoints'
      | 'code-graph-bindings'
      | 'local-dispatch-lease-sweeper'
    run: (signal: AbortSignal) => Promise<void>
  }> = []
  workers.push({
    name: 'local-dispatch-lease-sweeper',
    run: async (signal) => {
      while (!signal.aborted) {
        await domainTransaction(pool, async (client) => {
          const expiredProjects = await expireStaleDispatchLeasesToRecoveryPending(client)
          const convergedProjects = await convergeTimedOutRevokedDispatches(client, {})
          for (const projectId of new Set([...expiredProjects, ...convergedProjects])) {
            await recordProjectChange({
              client,
              projectId: projectId as Parameters<typeof recordProjectChange>[0]['projectId'],
              kind: 'conversation'
            })
          }
        })
        await delay(10_000, undefined, { signal }).catch((error: unknown) => {
          if (!signal.aborted) throw error
        })
      }
    }
  })
  const runTurn = createBackendGeneration({
    pool,
    domain: generation,
    config,
    secrets,
    userRequests,
    ...(officialServices && config.officialMemory
      ? {
          official: {
            services: officialServices,
            config: config.officialMemory
          }
        }
      : {}),
    transport: options.modelTransport
  })
  if (config.model.kind === 'enabled')
    workers.push({
      name: 'generation',
      run: createGenerationWorker({
        pool,
        domain: generation,
        piChatEnabled: Boolean(config.piChatDirectory),
        run: runTurn,
        issuer: config.identity.issuer
      })
    })
  if (config.model.kind === 'enabled') {
    if (panelUrl && officialServices && config.officialMemory)
      workers.push({
        name: 'code-graph-bindings',
        run: createCodeGraphWorker({
          pool,
          url: panelUrl,
          config: config.officialMemory,
          services: officialServices
        })
      })
    const configuration = config.model.configuration
    workers.push({
      name: 'contribution-drafts',
      run: createContributionDraftWorker({
        pool,
        configuration,
        issuer: config.identity.issuer,
        transport: options.modelTransport,
        inputTokens: Math.min(
          config.limits.inputTokens,
          (config.limits.modelWindowTokens ?? Infinity) - config.limits.outputTokens
        ),
        outputTokens: config.limits.outputTokens
      })
    })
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
        ? {
            kind: 'supported',
            revision: `${config.piChatDirectory ? PI_ROOM_CHAT_REVISION : 'mastra:'}${config.model.configuration.model}${MESSAGE_IMAGES_REVISION}${config.localDispatchV2Enabled ? LOCAL_DISPATCH_REVISION : ''}${ROOM_CLI_REVISION}`
          }
        : { kind: 'unsupported', reason: 'Model is not configured' },
    memory: officialServices
      ? { kind: 'supported', revision: 'tencent-agent-memory-v1' }
      : { kind: 'unsupported', reason: 'TencentDB-Agent-Memory is not configured' },
    semanticRecall: {
      kind: 'unsupported',
      reason: 'Recall is managed by the official Proxy; embedding availability is not verified'
    },
    multiUser: { kind: 'supported', revision: 'project-room-contributions-v1' }
  })
  const executionContext = createExecutionContext({
    pool,
    issuer: config.identity.issuer,
    memory:
      officialServices && config.officialMemory
        ? { services: officialServices, config: config.officialMemory }
        : undefined
  })
  return {
    deliverables: createProjectDeliverableDomain(pool, deliverableStorage),
    deliverableObjects:
      config.deliverableStorage?.kind === 'local'
        ? createLocalDeliverableObjectRoutes(config.deliverableStorage)
        : undefined,
    execution: createProjectExecution({
      pool,
      issuer: config.identity.issuer,
      multiMemberExecutionEnabled: config.multiMemberExecutionEnabled
    }),
    contributions: createContributionDomain(
      pool,
      verifier.directory,
      config.model.kind === 'enabled'
    ),
    localDispatchContext: createLocalDispatchMcpContext(pool),
    executionContext,
    domain,
    verifier,
    context,
    turns,
    visibleMemory: createVisibleMemory(pool),
    plans: {
      ...createPlanDomain({ pool }),
      ...createPlanWorkDomain(pool),
      connectExecutionAgent: executionContext.connectExecutionAgent
    },
    notifications: createProjectNotifications({ pool }),
    personalWork: createPersonalWork(pool, config.workActivity),
    capabilities,
    workers,
    runTurn,
    officialControl,
    userRequests,
    officeConnectors: secretConfiguration
      ? createOfficeConnectors({
          pool,
          issuer: config.identity.issuer,
          key: secretConfiguration.key,
          apps: config.office,
          model: config.model.kind === 'enabled' ? config.model.configuration : undefined,
          modelTransport: options.modelTransport
        })
      : undefined,
    personalConnectors: secretConfiguration
      ? createPersonalConnectors({
          pool,
          issuer: config.identity.issuer,
          key: secretConfiguration.key,
          google: config.google,
          model: config.model.kind === 'enabled' ? config.model.configuration : undefined,
          modelTransport: options.modelTransport
        })
      : undefined,
    secrets
  }
}
export type ProjectAssistantBackend = ReturnType<typeof createProjectAssistantBackend>
