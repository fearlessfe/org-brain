import { z } from 'zod'

export const CONTRACT_VERSION = 1
export const API_PREFIX = '/v1/project-assistant'
export const REVOCATION_ERRORS_HEADER = 'x-orca-revocation-errors'
export const ErrorCodeSchema = z.enum([
  'invalid-input',
  'unsupported-capability',
  'unauthenticated',
  'forbidden',
  'host-revoked',
  'room-access-revoked',
  'not-found',
  'version-conflict',
  'idempotency-conflict',
  'attempt-conflict',
  'project-archived',
  'active-turn',
  'run-revoked',
  'invitation-exhausted',
  'input-too-large',
  'quota-exceeded',
  'model-failed',
  'service-unavailable',
  'cursor-expired',
  'invitation-expired',
  'cancelled'
])
export const ApiErrorSchema = z
  .object({
    code: ErrorCodeSchema,
    message: z.string().min(1).max(512),
    retryable: z.boolean(),
    currentVersion: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional()
  })
  .strict()
export const ERROR_HTTP_STATUS = {
  'invalid-input': 400,
  'unsupported-capability': 501,
  unauthenticated: 401,
  forbidden: 403,
  'host-revoked': 403,
  'room-access-revoked': 403,
  'not-found': 404,
  'version-conflict': 409,
  'idempotency-conflict': 409,
  'attempt-conflict': 409,
  'project-archived': 409,
  'active-turn': 409,
  'run-revoked': 409,
  'invitation-exhausted': 409,
  'input-too-large': 413,
  'quota-exceeded': 429,
  'model-failed': 502,
  'service-unavailable': 503,
  'cursor-expired': 410,
  'invitation-expired': 410,
  cancelled: 409
} as const satisfies Record<z.infer<typeof ErrorCodeSchema>, number>

export const CapabilitySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('supported'), revision: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('unsupported'), reason: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('unverified') }).strict()
])
export const CapabilitiesSchema = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    capabilitiesVersion: z.literal(1),
    model: CapabilitySchema,
    memory: CapabilitySchema,
    semanticRecall: CapabilitySchema,
    multiUser: CapabilitySchema
  })
  .strict()
export const PI_ROOM_CHAT_REVISION = 'pi-room-chat-v1:'
export const MESSAGE_IMAGES_REVISION = ':images-v1'
export const ROOM_CLI_REVISION = ':room-cli-v2'
export const LOCAL_DISPATCH_REVISION = ':local-dispatch-v1'
export function supportsRoomCli(capabilities: z.infer<typeof CapabilitiesSchema>) {
  return (
    capabilities.model.kind === 'supported' &&
    capabilities.model.revision.includes(ROOM_CLI_REVISION)
  )
}
export function supportsLocalDispatch(
  capabilities: z.infer<typeof CapabilitiesSchema> | undefined
) {
  return (
    capabilities?.model.kind === 'supported' &&
    capabilities.model.revision.includes(LOCAL_DISPATCH_REVISION)
  )
}
export function supportsMessageImages(
  capabilities: z.infer<typeof CapabilitiesSchema> | undefined
) {
  return (
    capabilities?.model.kind === 'supported' &&
    capabilities.model.revision.includes(MESSAGE_IMAGES_REVISION)
  )
}
export function supportsRoomChatQueue(
  capabilities: z.infer<typeof CapabilitiesSchema> | undefined
) {
  return (
    capabilities?.model.kind === 'supported' &&
    capabilities.model.revision.startsWith(PI_ROOM_CHAT_REVISION)
  )
}
export type ApiError = z.infer<typeof ApiErrorSchema>
export type Result<T> = { kind: 'ok'; value: T } | { kind: 'error'; error: ApiError }
