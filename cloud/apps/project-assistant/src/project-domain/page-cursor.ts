import {
  PageCursorSchema,
  SubjectSchema,
  type Subject
} from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'
import { fail } from './domain-error.js'

const CursorSchema = z
  .object({
    version: z.literal(1),
    kind: z.enum(['projects', 'conversations', 'messages', 'proposals']),
    subject: SubjectSchema,
    scope: z.string().max(128),
    after: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    upper: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
  })
  .strict()
  .refine((value) => value.after <= value.upper)

type PageScope = { kind: z.infer<typeof CursorSchema>['kind']; subject: Subject; scope: string }
export function readPageCursor(
  input: PageScope & { cursor?: string }
): { after: number; upper: number } | null {
  if (input.cursor === undefined) return null
  try {
    const cursor = CursorSchema.parse(
      JSON.parse(Buffer.from(input.cursor, 'base64url').toString('utf8'))
    )
    if (
      cursor.kind !== input.kind ||
      cursor.subject !== input.subject ||
      cursor.scope !== input.scope
    )
      fail('invalid-input')
    return { after: cursor.after, upper: cursor.upper }
  } catch {
    return fail('invalid-input')
  }
}

export function nextPageCursor(input: PageScope & { after: number; upper: number }) {
  return PageCursorSchema.parse(
    Buffer.from(JSON.stringify(CursorSchema.parse({ version: 1, ...input }))).toString('base64url')
  )
}
