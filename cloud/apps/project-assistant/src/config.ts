import { z } from 'zod'

const ConfigSchema = z.object({
  PROJECT_ASSISTANT_HOST: z.enum(['127.0.0.1', '::1', '0.0.0.0']).default('127.0.0.1'),
  PROJECT_ASSISTANT_PORT: z.coerce.number().int().min(1).max(65535).default(4319)
})

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const result = ConfigSchema.safeParse(env)
  if (!result.success) {
    const fields = result.error.issues.map((issue) => issue.path.join('.'))
    throw new Error(`Invalid project assistant configuration: ${fields.join(', ')}`)
  }
  return { host: result.data.PROJECT_ASSISTANT_HOST, port: result.data.PROJECT_ASSISTANT_PORT }
}
