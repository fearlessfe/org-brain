import { SubjectSchema } from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'

export const AccountDirectoryConfigSchema = z
  .object({
    url: z.string().url(),
    apiKey: z.string().min(32).max(8192)
  })
  .strict()

const AccountSchema = z.object({
  id: SubjectSchema,
  banned_until: z.string().nullable().optional(),
  deleted_at: z.string().nullable().optional(),
  user_metadata: z
    .object({
      display_name: z.string().optional(),
      full_name: z.string().optional()
    })
    .optional()
})

export function createAccountDirectory(config: z.infer<typeof AccountDirectoryConfigSchema>) {
  return async (subject: string, signal: AbortSignal) => {
    const id = SubjectSchema.parse(subject)
    const response = await fetch(`${config.url.replace(/\/$/, '')}/admin/users/${id}`, {
      headers: { Authorization: `Bearer ${config.apiKey}`, apikey: config.apiKey },
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      redirect: 'error'
    })
    const checkedAt = new Date().toISOString()
    if (response.status === 404)
      return { displayName: `Orca ${id}`, status: 'inactive' as const, checkedAt }
    if (!response.ok) throw new Error('Account directory unavailable')
    const account = AccountSchema.parse(await response.json())
    if (account.id !== id) throw new Error('Account directory identity mismatch')
    const banned = account.banned_until ? Date.parse(account.banned_until) : 0
    if (!Number.isFinite(banned)) throw new Error('Account directory status invalid')
    return {
      displayName: (
        account.user_metadata?.display_name?.trim() ||
        account.user_metadata?.full_name?.trim() ||
        `Orca ${id}`
      ).slice(0, 200),
      status:
        account.deleted_at || banned > Date.now() ? ('inactive' as const) : ('active' as const),
      checkedAt
    }
  }
}
