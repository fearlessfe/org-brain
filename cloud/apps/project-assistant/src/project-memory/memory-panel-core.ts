import { z } from 'zod'
import type { createMemoryCoreWorkspaces } from './memory-core-workspaces.js'

export type PanelCore = ReturnType<typeof createMemoryCoreWorkspaces>
export const PanelBodySchema = z.record(z.string(), z.unknown())
export const PanelEntitySchema = z
  .object({
    team_id: z.string().min(1),
    owner_user_id: z.string().optional(),
    visibility: z.string().optional()
  })
  .passthrough()
export const PanelAuthSchema = z.object({
  valid: z.literal(true),
  user: z.object({
    user_id: z.string().uuid(),
    user_type: z.literal('normal'),
    username: z.string(),
    created_at: z.string()
  })
})
export const PanelPageSchema = z.object({
  items: z.array(PanelBodySchema),
  total: z.number().int().nonnegative()
})
export const PanelPaginationSchema = z.object({
  limit: z.number().int().min(1).max(1000).default(100),
  offset: z.number().int().min(0).max(100_000).default(0)
})

export function panelPage(items: unknown[], body: unknown) {
  const { limit, offset } = PanelPaginationSchema.parse(body)
  return { items: items.slice(offset, offset + limit), total: items.length, limit, offset }
}

export async function readPanelList(input: {
  core: PanelCore
  action: string
  body: z.infer<typeof PanelBodySchema>
  userKey: string
  signal: AbortSignal
}) {
  const items: Array<z.infer<typeof PanelBodySchema>> = []
  for (let offset = 0; offset < 1000; offset += 100) {
    const page = PanelPageSchema.parse(
      await input.core.request(
        `/v3/meta/${input.action}`,
        {
          ...input.body,
          limit: 100,
          offset
        },
        input.signal,
        input.userKey
      )
    )
    items.push(...page.items)
    if (items.length >= page.total) return items
    if (page.items.length === 0) break
  }
  throw new Error('Panel inventory exceeds supported boundary')
}

const credentialFields = new Set([
  'user_key',
  'default_user_key',
  'key_value',
  'password',
  'api_key',
  'token',
  'secret'
])
export function redactPanelCredentials(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactPanelCredentials)
  if (value === null || typeof value !== 'object') return value
  const parsed = PanelBodySchema.parse(value)
  return Object.fromEntries(
    Object.entries(parsed)
      .filter(([key]) => !credentialFields.has(key.toLowerCase()))
      .map(([key, item]) => [key, redactPanelCredentials(item)])
  )
}
