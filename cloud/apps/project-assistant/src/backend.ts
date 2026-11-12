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
import { persistContextSnapshot } from './project-context/context-snapshot-store.js'
import { createPlanDomain } from './project-domain/plans.js'
import { createPlanGenerationHooks } from './project-domain/plan-generation.js'
import {
  createProjectNotifications,
  recordProjectChange
} from './project-notifications/project-changes.js'
import { createRealtimePublisher } from './project-notifications/realtime-publisher.js'
import { createMemoryCoreClient } from './project-memory/memory-core-client.js'
import { createMemorySync } from './project-memory/memory-sync.js'
import { createMemorySyncWorker } from './project-memory/memory-sync-worker.js'
import { createMemoryRecall } from './project-memory/memory-recall.js'
import { createBackendGeneration } from './backend-generation.js'
import { domainResult, fail } from './project-domain/domain-error.js'

export function createProjectAssistantBackend(options: {
  pool: Pool
  config: Extract<BackendConfig, { kind: 'enabled' }>
  modelTransport?: typeof fetch
  publisherRequest?: typeof fetch
}) {
  const { pool, config } = options
  const verifier = createSupabaseIdentityVerifier(config.identity)
  const domain = createProjectDomain({
    pool,
    assertProjectCanArchive,
    recordChange: recordProjectChange
  })
  const context = createContextDomain({ pool, recordChange: recordProjectChange })
  const generation = createGenerationDomain({
    pool,
    hooks: {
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
        await persistContextSnapshot({ client, identity: claim.identity, snapshot })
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
    name: 'generation' | 'memory' | 'publisher'
    run: (signal: AbortSignal) => Promise<void>
  }> = []
  const memory =
    config.memory.kind === 'enabled'
      ? createMemoryCoreClient(config.memory.configuration)
      : undefined
  const sync = memory ? createMemorySync({ pool, memory }) : undefined
  const recall = memory ? createMemoryRecall({ pool, memory }) : undefined
  const runTurn = createBackendGeneration({
    pool,
    domain: generation,
    config,
    recall,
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
  if (sync)
    workers.push({
      name: 'memory',
      run: createMemorySyncWorker({ pool, sync, issuer: config.identity.issuer }).run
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
    memory: memory
      ? { kind: 'supported', revision: 'memory-core-v3-l0' }
      : { kind: 'unsupported', reason: 'Memory is not configured' },
    semanticRecall: {
      kind: 'unsupported',
      reason: 'The configured MemoryCore adapter has no verified semantic retrieval'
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
    sync
  }
}
export type ProjectAssistantBackend = ReturnType<typeof createProjectAssistantBackend>
