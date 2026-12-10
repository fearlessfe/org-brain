import { isAbsolute } from 'node:path'
import {
  loadOfficialMemoryConfiguration,
  type OfficialMemoryConfiguration
} from './official-memory/configuration.js'
import { z } from 'zod'
import { parseModelConfiguration } from './conversation-agent/model-configuration.js'
import { parseRealtimePublisherConfiguration } from './project-notifications/realtime-publisher.js'

const LimitsSchema = z
  .object({
    inputTokens: z.coerce.number().int().min(1).max(200_000).default(24_000),
    contextTokens: z.coerce.number().int().min(1).max(200_000).default(12_000),
    outputTokens: z.coerce.number().int().min(1).max(16_000).default(16_000),
    leaseMs: z.coerce.number().int().min(100).max(300_000).default(30_000),
    modelWindowTokens: z.coerce.number().int().min(4096).max(2_000_000).optional()
  })
  .refine((value) => value.contextTokens <= value.inputTokens)
const OptionalInteger = z.coerce.number().int().positive().optional()
const BooleanFlag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true')

export function isMultiMemberExecutionEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env.PROJECT_ASSISTANT_MULTI_MEMBER_EXECUTION_ENABLED?.trim().toLowerCase()
  return value !== 'false' && value !== '0'
}

export function isLocalDispatchV2Enabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env.PROJECT_ASSISTANT_LOCAL_DISPATCH_V2_ENABLED?.trim().toLowerCase()
  return value !== 'false' && value !== '0'
}

export function loadRuntimeComponents(env: NodeJS.ProcessEnv) {
  if (Object.keys(env).some((key) => key.startsWith('PROJECT_ASSISTANT_MEMORY_'))) {
    throw new Error(
      'Legacy memory configuration is no longer supported; use PROJECT_ASSISTANT_TENCENT_* configuration'
    )
  }
  try {
    const modelFields = [
      'PROJECT_ASSISTANT_ANTHROPIC_API_KEY',
      'PROJECT_ASSISTANT_MODEL',
      'PROJECT_ASSISTANT_ANTHROPIC_BASE_URL',
      'PROJECT_ASSISTANT_MODEL_TIMEOUT_MS',
      'PROJECT_ASSISTANT_EXTRACTION_OUTPUT_TOKENS'
    ]
    const model = modelFields.some((field) => env[field] !== undefined)
      ? {
          kind: 'enabled' as const,
          configuration: parseModelConfiguration({
            apiKey: env.PROJECT_ASSISTANT_ANTHROPIC_API_KEY,
            model: env.PROJECT_ASSISTANT_MODEL,
            baseUrl: env.PROJECT_ASSISTANT_ANTHROPIC_BASE_URL,
            timeoutMs: OptionalInteger.parse(env.PROJECT_ASSISTANT_MODEL_TIMEOUT_MS),
            extractionMaxOutputTokens: OptionalInteger.parse(
              env.PROJECT_ASSISTANT_EXTRACTION_OUTPUT_TOKENS
            )
          })
        }
      : { kind: 'disabled' as const }
    const realtimeFields = [
      'PROJECT_ASSISTANT_REALTIME_PUBLISH_URL',
      'PROJECT_ASSISTANT_REALTIME_SERVICE_ROLE_KEY',
      'PROJECT_ASSISTANT_REALTIME_TENANT_HOST',
      'PROJECT_ASSISTANT_REALTIME_ALLOW_INSECURE_HTTP'
    ]
    const realtime = realtimeFields.some((field) => env[field] !== undefined)
      ? {
          kind: 'enabled' as const,
          configuration: parseRealtimePublisherConfiguration({
            publishUrl: env.PROJECT_ASSISTANT_REALTIME_PUBLISH_URL,
            serviceRoleKey: env.PROJECT_ASSISTANT_REALTIME_SERVICE_ROLE_KEY,
            tenantHost: env.PROJECT_ASSISTANT_REALTIME_TENANT_HOST,
            allowInsecureHttp: BooleanFlag.parse(env.PROJECT_ASSISTANT_REALTIME_ALLOW_INSECURE_HTTP)
          })
        }
      : { kind: 'disabled' as const }
    const limits = LimitsSchema.parse({
      inputTokens: env.PROJECT_ASSISTANT_INPUT_TOKENS,
      contextTokens: env.PROJECT_ASSISTANT_CONTEXT_TOKENS,
      outputTokens: env.PROJECT_ASSISTANT_OUTPUT_TOKENS,
      leaseMs: env.PROJECT_ASSISTANT_GENERATION_LEASE_MS,
      modelWindowTokens: env.PROJECT_ASSISTANT_MODEL_CONTEXT_TOKENS
    })
    const officialMemory = loadOfficialMemoryConfiguration(env)
    const result: { officialMemory?: OfficialMemoryConfiguration } = officialMemory
      ? { officialMemory }
      : {}
    if (model.kind === 'enabled' && !officialMemory) {
      throw new Error('TencentDB-Agent-Memory is required for generation')
    }
    const piChatDirectory = z
      .string()
      .min(1)
      .refine(isAbsolute)
      .optional()
      .parse(env.PROJECT_ASSISTANT_PI_CHAT_DIRECTORY)
    if (piChatDirectory && model.kind !== 'enabled') throw new Error('Pi chat requires a model')
    return {
      model,
      realtime,
      limits,
      multiMemberExecutionEnabled: isMultiMemberExecutionEnabled(env),
      localDispatchV2Enabled: isLocalDispatchV2Enabled(env),
      ...result,
      ...(piChatDirectory && { piChatDirectory })
    }
  } catch {
    throw new Error('Invalid project assistant model, memory, realtime or generation configuration')
  }
}
