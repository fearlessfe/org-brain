import { z } from 'zod'

const ModelBaseUrlSchema = z
  .string()
  .trim()
  .url()
  .refine((value) => {
    try {
      const url = new URL(value)
      return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
    } catch {
      return false
    }
  })
  .transform((value) => {
    const baseUrl = new URL(value).href.replace(/\/+$/, '')
    return baseUrl.endsWith('/v1') ? baseUrl : `${baseUrl}/v1`
  })

const ModelConfigurationSchema = z
  .object({
    apiKey: z.string().trim().min(1),
    model: z.string().trim().min(1).max(200),
    baseUrl: ModelBaseUrlSchema.default('https://api.anthropic.com/v1'),
    timeoutMs: z.number().int().min(1).max(300_000).default(120_000),
    extractionMaxOutputTokens: z.number().int().min(1).max(8_000).default(4_000)
  })
  .strict()

export type ModelConfiguration = z.infer<typeof ModelConfigurationSchema>

export function parseModelConfiguration(value: unknown): ModelConfiguration {
  const result = ModelConfigurationSchema.safeParse(value)
  if (!result.success) throw new Error('Invalid project assistant model configuration')
  return result.data
}
