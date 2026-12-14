import path from 'node:path'
import type { LocalDeliverableStorageConfig } from './local-object-storage.js'
import type { S3DeliverableStorageConfig } from './s3-object-storage.js'

export type DeliverableStorageConfig = LocalDeliverableStorageConfig | S3DeliverableStorageConfig

export function loadDeliverableStorageConfig(
  env: NodeJS.ProcessEnv
): DeliverableStorageConfig | undefined {
  const localFields = [
    'PROJECT_ASSISTANT_DELIVERABLE_LOCAL_ROOT',
    'PROJECT_ASSISTANT_DELIVERABLE_PUBLIC_URL',
    'PROJECT_ASSISTANT_DELIVERABLE_SIGNING_SECRET'
  ] as const
  const s3Fields = [
    'PROJECT_ASSISTANT_DELIVERABLE_S3_ENDPOINT',
    'PROJECT_ASSISTANT_DELIVERABLE_S3_BUCKET',
    'PROJECT_ASSISTANT_DELIVERABLE_S3_REGION',
    'PROJECT_ASSISTANT_DELIVERABLE_S3_ACCESS_KEY_ID',
    'PROJECT_ASSISTANT_DELIVERABLE_S3_SECRET_ACCESS_KEY'
  ] as const
  const localCount = localFields.filter((field) => env[field] !== undefined).length
  const s3Count = s3Fields.filter((field) => env[field] !== undefined).length
  if (!localCount && !s3Count) return undefined
  if (localCount && s3Count) throw new Error('Choose one project deliverable storage backend')
  if (localCount) {
    if (localCount !== localFields.length)
      throw new Error('Incomplete local deliverable storage configuration')
    const signingSecret = env.PROJECT_ASSISTANT_DELIVERABLE_SIGNING_SECRET!
    if (signingSecret.length < 32) throw new Error('Deliverable signing secret is too short')
    return {
      kind: 'local',
      root: path.resolve(env.PROJECT_ASSISTANT_DELIVERABLE_LOCAL_ROOT!),
      publicUrl: env.PROJECT_ASSISTANT_DELIVERABLE_PUBLIC_URL!,
      signingSecret
    }
  }
  if (s3Count !== s3Fields.length)
    throw new Error('Incomplete S3 deliverable storage configuration')
  return {
    kind: 's3',
    endpoint: env.PROJECT_ASSISTANT_DELIVERABLE_S3_ENDPOINT!,
    bucket: env.PROJECT_ASSISTANT_DELIVERABLE_S3_BUCKET!,
    region: env.PROJECT_ASSISTANT_DELIVERABLE_S3_REGION!,
    accessKeyId: env.PROJECT_ASSISTANT_DELIVERABLE_S3_ACCESS_KEY_ID!,
    secretAccessKey: env.PROJECT_ASSISTANT_DELIVERABLE_S3_SECRET_ACCESS_KEY!,
    ...(env.PROJECT_ASSISTANT_DELIVERABLE_S3_SESSION_TOKEN
      ? { sessionToken: env.PROJECT_ASSISTANT_DELIVERABLE_S3_SESSION_TOKEN }
      : {})
  }
}
