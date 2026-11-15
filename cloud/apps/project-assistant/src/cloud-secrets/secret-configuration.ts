import { z } from 'zod'

const Configuration = z
  .object({
    key: z.string().regex(/^[a-f0-9]{64}$/i),
    serverName: z.string().trim().min(1).max(200).default('Cloud Agent server'),
    executorUrl: z.string().url().optional(),
    executorKey: z.string().min(32).max(1024).optional()
  })
  .refine((value) => Boolean(value.executorUrl) === Boolean(value.executorKey))

export type CloudSecretConfiguration = z.infer<typeof Configuration>

export function loadCloudSecretConfiguration(
  env: NodeJS.ProcessEnv
): CloudSecretConfiguration | undefined {
  const names = [
    'PROJECT_ASSISTANT_SECRET_KEY',
    'PROJECT_ASSISTANT_SECRET_SERVER_NAME',
    'PROJECT_ASSISTANT_SECRET_EXECUTOR_URL',
    'PROJECT_ASSISTANT_SECRET_EXECUTOR_KEY'
  ]
  if (!names.some((name) => env[name] !== undefined)) return undefined
  const parsed = Configuration.safeParse({
    key: env.PROJECT_ASSISTANT_SECRET_KEY,
    serverName: env.PROJECT_ASSISTANT_SECRET_SERVER_NAME,
    executorUrl: env.PROJECT_ASSISTANT_SECRET_EXECUTOR_URL,
    executorKey: env.PROJECT_ASSISTANT_SECRET_EXECUTOR_KEY
  })
  if (!parsed.success) throw new Error('Invalid project assistant credential configuration')
  if (parsed.data.executorUrl) {
    const url = new URL(parsed.data.executorUrl)
    if (
      url.protocol !== 'http:' ||
      !['127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash
    ) {
      throw new Error('Invalid project assistant credential executor configuration')
    }
  }
  return parsed.data
}
