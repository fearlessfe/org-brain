import { z } from 'zod'
import type { MemoryBackend } from '../ports/memory.js'
import { MemoryCoreConfigSchema } from './memory-core-contract.js'
import { createMemoryCoreClient } from './memory-core-client.js'

const ConfigurationSchema = z
  .object({
    provider: z.literal('memory-core'),
    configuration: MemoryCoreConfigSchema
  })
  .strict()

export function parseMemoryBackendConfiguration(env: NodeJS.ProcessEnv) {
  return ConfigurationSchema.parse({
    provider: env.PROJECT_ASSISTANT_MEMORY_PROVIDER ?? 'memory-core',
    configuration: {
      url: env.PROJECT_ASSISTANT_MEMORY_URL,
      apiKey: env.PROJECT_ASSISTANT_MEMORY_API_KEY,
      serviceId: env.PROJECT_ASSISTANT_MEMORY_SERVICE_ID,
      recallMode: env.PROJECT_ASSISTANT_MEMORY_RECALL_MODE,
      semanticProtocol: env.PROJECT_ASSISTANT_MEMORY_SEMANTIC_PROTOCOL,
      timeoutMs: z.coerce
        .number()
        .int()
        .positive()
        .optional()
        .parse(env.PROJECT_ASSISTANT_MEMORY_TIMEOUT_MS)
    }
  })
}

export function createMemoryBackend(config: z.infer<typeof ConfigurationSchema>): MemoryBackend {
  switch (config.provider) {
    case 'memory-core': {
      const client = createMemoryCoreClient(config.configuration)
      return { port: client, fitsWrite: client.fitsWrite, capabilities: client.capabilities }
    }
    default: {
      const exhaustive: never = config.provider
      return exhaustive
    }
  }
}
