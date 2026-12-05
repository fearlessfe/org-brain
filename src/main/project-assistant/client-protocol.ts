import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  ApiErrorSchema,
  type ApiError,
  type Result,
  type SessionSchema
} from '@orca-cloud/project-assistant-contract'

export type Parser<T> = { parse(value: unknown): T }
export type PublicSession = ReturnType<typeof SessionSchema.parse>
export const UserSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().uuid(),
    email: z.string().email(),
    is_anonymous: z.literal(false)
  })
)
export const TokenResponseSchema = lazyZodSchema(() =>
  z.object({
    access_token: z.string().min(1).max(16_384),
    refresh_token: z.string().min(1).max(16_384),
    expires_in: z.number().int().positive().max(86_400),
    token_type: z.literal('bearer'),
    user: UserSchema
  })
)
export const StoredSessionSchema = lazyZodSchema(() =>
  z
    .object({
      accessToken: z.string().min(1).max(16_384),
      refreshToken: z.string().min(1).max(16_384),
      expiresAt: z.number().finite().positive(),
      subject: z.string().uuid(),
      email: z.string().email()
    })
    .strict()
)
export type StoredSession = z.infer<typeof StoredSessionSchema>
export const PendingAuthSchema = lazyZodSchema(() =>
  z
    .object({
      verifier: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
      state: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
      expiresAt: z.number().finite().positive()
    })
    .strict()
)
export type PendingAuth = z.infer<typeof PendingAuthSchema>
export type CredentialStore = {
  read(): Promise<StoredSession | null>
  write(session: StoredSession): Promise<void>
  clear(): Promise<void>
  readPendingAuth(): Promise<PendingAuth | null>
  writePendingAuth(flow: PendingAuth): Promise<void>
  clearPendingAuth(): Promise<void>
}
export class AssistantClientError extends Error {
  constructor(readonly error: ApiError) {
    super(error.message)
  }
}
export function clientError(code: ApiError['code'], message: string, retryable = false) {
  return new AssistantClientError({ code, message, retryable })
}
export function failure(error: unknown): Result<never> {
  return {
    kind: 'error',
    error:
      error instanceof AssistantClientError
        ? error.error
        : { code: 'service-unavailable', message: 'Project assistant unavailable', retryable: true }
  }
}
export function parseApiError(value: unknown): ApiError | undefined {
  if (typeof value !== 'object' || value === null || !('error' in value)) {
    return undefined
  }
  const parsed = ApiErrorSchema.safeParse(value.error)
  return parsed.success ? parsed.data : undefined
}
export async function resultOf<T>(action: () => Promise<T>): Promise<Result<T>> {
  try {
    return { kind: 'ok', value: await action() }
  } catch (error) {
    return failure(error)
  }
}

export function parseInput<T>(schema: Parser<T>, raw: unknown): T {
  try {
    return schema.parse(raw)
  } catch {
    throw clientError('invalid-input', 'Invalid project assistant input')
  }
}
