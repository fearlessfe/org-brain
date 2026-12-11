import { z } from 'zod'
import { LocalDispatchPartRefSchema } from './execution.js'
import { WorkspaceRepositorySuggestionSchema } from './project.js'
import { AskUserDetailsSchema, AskUserResultSchema } from './user-requests.js'

export const RESPONSE_PARTS_HEADER = 'X-Orca-Response-Parts'
export const ResponsePartSchema = z.discriminatedUnion('kind', [
  z
    .object({ kind: z.literal('text'), id: z.string().max(256), text: z.string().max(128_000) })
    .strict(),
  z
    .object({
      kind: z.literal('reasoning'),
      id: z.string().max(256),
      text: z.string().max(128_000)
    })
    .strict(),
  z
    .object({
      kind: z.literal('tool'),
      id: z.string().max(256),
      name: z.string().max(256),
      category: z.enum(['tool', 'skill', 'subagent']),
      state: z.enum(['running', 'completed', 'failed']),
      question: AskUserDetailsSchema.optional(),
      answer: AskUserResultSchema.optional(),
      localDispatch: LocalDispatchPartRefSchema.optional(),
      repositorySuggestions: z.array(WorkspaceRepositorySuggestionSchema).min(1).max(20).optional()
    })
    .strict()
])
export const ResponsePartsSchema = z.array(ResponsePartSchema).max(512)
export type ResponsePart = z.infer<typeof ResponsePartSchema>
export type ResponseActivity =
  | { kind: 'reasoning'; id: string; text: string }
  | Extract<ResponsePart, { kind: 'tool' }>

export function appendResponseText(parts: ResponsePart[], text: string): void {
  const last = parts.at(-1)
  if (last?.kind === 'text') last.text += text
  else parts.push({ kind: 'text', id: `text-${parts.length}`, text })
}

export function applyResponseActivity(parts: ResponsePart[], activity: ResponseActivity): void {
  const existing = parts.find(
    (part) => part.kind === activity.kind && 'id' in part && part.id === activity.id
  )
  if (activity.kind === 'reasoning' && existing?.kind === 'reasoning')
    existing.text += activity.text
  else if (activity.kind === 'tool' && existing?.kind === 'tool') Object.assign(existing, activity)
  else parts.push({ ...activity })
}
