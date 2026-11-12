import { z } from 'zod'

const ModelConfigurationSchema = z
  .object({
    apiKey: z.string().trim().min(1),
    model: z.string().trim().min(1).max(200),
    timeoutMs: z.number().int().min(1).max(300_000).default(60_000),
    extractionMaxOutputTokens: z.number().int().min(1).max(8_000).default(2_000)
  })
  .strict()

export type ModelConfiguration = z.infer<typeof ModelConfigurationSchema>

export function parseModelConfiguration(value: unknown): ModelConfiguration {
  const result = ModelConfigurationSchema.safeParse(value)
  if (!result.success) throw new Error('Invalid project assistant model configuration')
  return result.data
}
