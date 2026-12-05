import { createHash } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

const ConfigSchema = lazyZodSchema(() =>
  z
    .object({
      apiUrl: z.string().url(),
      authUrl: z.string().url(),
      realtimeUrl: z.string().url().optional(),
      anonKey: z.string().min(1).max(8192),
      callbackUrl: z.string().url(),
      serviceKey: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
      allowDevelopmentLoopback: z.boolean().default(false),
      timeoutMs: z.number().int().min(10).max(120_000).default(15_000)
    })
    .strict()
)
export type ProjectAssistantClientConfig = z.input<typeof ConfigSchema>
export function parseClientConfig(input: ProjectAssistantClientConfig) {
  const config = ConfigSchema.parse(input)
  for (const value of [
    config.apiUrl,
    config.authUrl,
    ...(config.realtimeUrl ? [config.realtimeUrl] : [])
  ]) {
    const url = new URL(value)
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.protocol !== 'https:' &&
        !(config.allowDevelopmentLoopback && loopback && url.protocol === 'http:'))
    ) {
      throw new Error('Invalid project assistant service URL')
    }
  }
  if (config.realtimeUrl && new URL(config.realtimeUrl).origin !== new URL(config.authUrl).origin) {
    throw new Error('Project notifications must use the configured identity service origin')
  }
  const callback = new URL(config.callbackUrl)
  if (
    callback.username ||
    callback.password ||
    callback.search ||
    callback.hash ||
    !['https:', 'orca:'].includes(callback.protocol)
  ) {
    throw new Error('Invalid project assistant callback URL')
  }
  const apiUrl = new URL(config.apiUrl).href.replace(/\/$/, '')
  const authUrl = new URL(config.authUrl).href.replace(/\/$/, '')
  const serviceKey = createHash('sha256').update(`${apiUrl}\0${authUrl}`).digest('hex')
  if (config.serviceKey !== undefined && config.serviceKey !== serviceKey) {
    throw new Error('Invalid project assistant service identity')
  }
  return {
    ...config,
    apiUrl,
    authUrl,
    realtimeUrl: config.realtimeUrl
      ? new URL(config.realtimeUrl).href.replace(/\/$/, '')
      : undefined,
    serviceKey
  }
}
export type ClientConfig = ReturnType<typeof parseClientConfig>

export type WorkspaceConnection = Omit<ClientConfig, 'allowDevelopmentLoopback' | 'serviceKey'>
