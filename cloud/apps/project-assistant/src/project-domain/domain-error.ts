import { z } from 'zod'
import type { ApiError, Result } from '@orca-cloud/project-assistant-contract'

export class DomainError extends Error {
  constructor(readonly detail: ApiError) {
    super(detail.message)
  }
}

export function fail(code: ApiError['code'], currentVersion?: number): never {
  throw new DomainError({
    code,
    message: code === 'not-found' ? 'Resource not found' : code,
    retryable: code === 'service-unavailable',
    ...(currentVersion === undefined ? {} : { currentVersion })
  })
}

export function failWithMessage(code: ApiError['code'], message: string): never {
  throw new DomainError({
    code,
    message: message.slice(0, 512),
    retryable: code === 'service-unavailable'
  })
}

export async function domainResult<T>(operation: () => Promise<T>): Promise<Result<T>> {
  try {
    return { kind: 'ok', value: await operation() }
  } catch (error) {
    if (error instanceof DomainError) return { kind: 'error', error: error.detail }
    return {
      kind: 'error',
      error: { code: 'service-unavailable', message: 'Service unavailable', retryable: true }
    }
  }
}

export function parseCommand<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, input: unknown): T {
  const parsed = schema.safeParse(input)
  if (!parsed.success) fail('invalid-input')
  return parsed.data
}
