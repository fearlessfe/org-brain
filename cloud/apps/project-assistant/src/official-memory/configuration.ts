import { z } from 'zod'

const ServiceUrl = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value)
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    )
  })
  .transform((value) => value.replace(/\/+$/, ''))
export const OfficialMemoryConfigurationSchema = z
  .object({
    coreUrl: ServiceUrl,
    proxyUrl: ServiceUrl,
    knowledgeUrl: ServiceUrl,
    panelUrl: ServiceUrl.optional(),
    coreKey: z.string().default(''),
    adminUserKey: z.string().min(32),
    knowledgeKey: z.string().min(32),
    identitySeed: z.string().min(32),
    serviceId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
    timeoutMs: z.number().int().min(100).max(120_000).default(15_000)
  })
  .strict()
export type OfficialMemoryConfiguration = z.infer<typeof OfficialMemoryConfigurationSchema>

export function loadOfficialMemoryConfiguration(
  env: NodeJS.ProcessEnv
): OfficialMemoryConfiguration | undefined {
  if (!Object.keys(env).some((key) => key.startsWith('PROJECT_ASSISTANT_TENCENT_'))) {
    return undefined
  }
  return OfficialMemoryConfigurationSchema.parse({
    coreUrl: env.PROJECT_ASSISTANT_TENCENT_CORE_URL,
    proxyUrl: env.PROJECT_ASSISTANT_TENCENT_PROXY_URL,
    knowledgeUrl: env.PROJECT_ASSISTANT_TENCENT_KNOWLEDGE_URL,
    panelUrl: env.PROJECT_ASSISTANT_TENCENT_PANEL_URL,
    coreKey: env.PROJECT_ASSISTANT_TENCENT_CORE_KEY,
    adminUserKey: env.PROJECT_ASSISTANT_TENCENT_ADMIN_USER_KEY,
    knowledgeKey: env.PROJECT_ASSISTANT_TENCENT_KNOWLEDGE_KEY,
    identitySeed: env.PROJECT_ASSISTANT_TENCENT_IDENTITY_SEED,
    serviceId: env.PROJECT_ASSISTANT_TENCENT_SERVICE_ID,
    ...(env.PROJECT_ASSISTANT_TENCENT_TIMEOUT_MS
      ? { timeoutMs: Number(env.PROJECT_ASSISTANT_TENCENT_TIMEOUT_MS) }
      : {})
  })
}
