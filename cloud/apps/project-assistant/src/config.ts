import { officeConfiguration, type OfficeApps } from './office-connectors/oauth.js'
import { googleConfiguration } from './personal-connectors/google.js'
import { z } from 'zod'
import {
  isMultiMemberExecutionEnabled,
  loadRuntimeComponents
} from './backend-runtime-configuration.js'

export { isMultiMemberExecutionEnabled }
import { loadIdentityConfig, type IdentityConfig } from './identity/supabase-identity.js'
import {
  loadDeliverableStorageConfig,
  type DeliverableStorageConfig
} from './deliverables/storage-config.js'
import {
  loadCloudSecretConfiguration,
  type CloudSecretConfiguration
} from './cloud-secrets/secret-configuration.js'

const ConfigSchema = z.object({
  PROJECT_ASSISTANT_HOST: z.enum(['127.0.0.1', '::1', '0.0.0.0']).default('127.0.0.1'),
  PROJECT_ASSISTANT_PORT: z.coerce.number().int().min(1).max(65535).default(4319)
})

function workActivityAudience(value = 'off'): 'all' | ReadonlySet<string> {
  const setting = value.trim().toLowerCase()
  if (setting === 'all') return 'all'
  if (setting === 'off') return new Set()
  const accounts = z.array(z.string().trim().uuid()).safeParse(setting.split(','))
  if (!accounts.success)
    throw new Error('Invalid project assistant configuration: PROJECT_ASSISTANT_WORK_ACTIVITY')
  return new Set(accounts.data)
}

const DatabaseUrlSchema = z
  .string()
  .url()
  .refine((value) => {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    return (
      ['postgres:', 'postgresql:'].includes(url.protocol) &&
      url.username.length > 0 &&
      url.pathname.length > 1 &&
      !url.hash
    )
  })

export type BackendConfig =
  | { kind: 'disabled' }
  | ({
      kind: 'enabled'
      databaseUrl: string
      identity: IdentityConfig
      workActivity: ReturnType<typeof workActivityAudience>
      office?: OfficeApps
      google?: ReturnType<typeof googleConfiguration>
      secrets?: CloudSecretConfiguration
      deliverableStorage?: DeliverableStorageConfig
    } & ReturnType<typeof loadRuntimeComponents>)

function readDatabaseUrl(value: unknown, field: string): string {
  const parsed = DatabaseUrlSchema.safeParse(value)
  if (!parsed.success) throw new Error(`Invalid project assistant configuration: ${field}`)
  return parsed.data
}

function loadBackendConfig(env: NodeJS.ProcessEnv): BackendConfig {
  const fields = [
    'PROJECT_ASSISTANT_DATABASE_URL',
    'PROJECT_ASSISTANT_AUTH_ISSUER',
    'PROJECT_ASSISTANT_AUTH_AUDIENCE',
    'PROJECT_ASSISTANT_AUTH_JWT_SECRET'
  ]
  const components = loadRuntimeComponents(env)
  const secrets = loadCloudSecretConfiguration(env)
  const google = googleConfiguration(env)
  const office = officeConfiguration(env)
  if (Object.keys(office).length && !secrets)
    throw new Error('Office connectors require secret storage')
  if (google && !secrets) throw new Error('Google connectors require secret storage')
  const deliverableStorage = loadDeliverableStorageConfig(env)
  if (!fields.some((field) => env[field] !== undefined)) {
    if (
      secrets ||
      deliverableStorage ||
      components.officialMemory ||
      [components.model, components.realtime].some((part) => part.kind === 'enabled')
    )
      throw new Error(
        'Project assistant components require business database and identity configuration'
      )
    return { kind: 'disabled' }
  }
  return {
    kind: 'enabled',
    databaseUrl: readDatabaseUrl(
      env.PROJECT_ASSISTANT_DATABASE_URL,
      'PROJECT_ASSISTANT_DATABASE_URL'
    ),
    identity: loadIdentityConfig(env),
    workActivity: workActivityAudience(env.PROJECT_ASSISTANT_WORK_ACTIVITY),
    ...(google ? { google } : {}),
    ...(Object.keys(office).length ? { office } : {}),
    ...(secrets ? { secrets } : {}),
    ...(deliverableStorage ? { deliverableStorage } : {}),
    ...components
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const result = ConfigSchema.safeParse(env)
  if (!result.success) {
    const fields = result.error.issues.map((issue) => issue.path.join('.'))
    throw new Error(`Invalid project assistant configuration: ${fields.join(', ')}`)
  }
  return {
    host: result.data.PROJECT_ASSISTANT_HOST,
    port: result.data.PROJECT_ASSISTANT_PORT,
    backend: loadBackendConfig(env)
  }
}

export function loadMigrationConfig(env: NodeJS.ProcessEnv = process.env) {
  return {
    databaseUrl: readDatabaseUrl(
      env.PROJECT_ASSISTANT_MIGRATION_DATABASE_URL,
      'PROJECT_ASSISTANT_MIGRATION_DATABASE_URL'
    )
  }
}
