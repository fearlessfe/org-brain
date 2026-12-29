import { PageCursorSchema } from '@orca-cloud/project-assistant-contract'
import type { z } from 'zod'
import { fail, parseCommand } from './domain-error.js'

export function readScopedCursor<T extends { scope: string }>(
  cursor: string | undefined,
  scope: string,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>
): T | null {
  if (cursor === undefined) return null
  const encoded = parseCommand(PageCursorSchema, cursor)
  const json = Buffer.from(encoded, 'base64url').toString('utf8')
  if (Buffer.from(json).toString('base64url') !== encoded) fail('invalid-input')
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return fail('invalid-input')
  }
  const parsed = parseCommand(schema, value)
  if (parsed.scope !== scope) fail('invalid-input')
  return parsed
}

export function encodeScopedCursor<T extends { scope: string }>(value: T) {
  return PageCursorSchema.parse(Buffer.from(JSON.stringify(value)).toString('base64url'))
}
