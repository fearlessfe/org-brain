import {
  MemberEmailSchema,
  SubjectSchema,
  type Subject
} from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'

export const AccountDirectoryConfigSchema = z
  .object({
    url: z.string().url(),
    apiKey: z.string().min(32).max(8192)
  })
  .strict()

const AccountSchema = z.object({
  id: SubjectSchema,
  email: z.string().nullish(),
  email_confirmed_at: z.string().nullish(),
  is_anonymous: z.boolean().optional(),
  banned_until: z.string().nullish(),
  deleted_at: z.string().nullish(),
  user_metadata: z
    .object({
      display_name: z.string().optional(),
      full_name: z.string().optional()
    })
    .optional()
})

function activeAccount(account: z.infer<typeof AccountSchema>) {
  const banned = account.banned_until ? Date.parse(account.banned_until) : 0
  if (!Number.isFinite(banned)) throw new Error('Account directory status invalid')
  return !account.deleted_at && !account.is_anonymous && banned <= Date.now()
}

export function createAccountDirectory(config: z.infer<typeof AccountDirectoryConfigSchema>) {
  const base = config.url.replace(/\/$/, '') + '/admin/users'
  const request = (url: string | URL, signal: AbortSignal) =>
    fetch(url, {
      headers: { Authorization: `Bearer ${config.apiKey}`, apikey: config.apiKey },
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      redirect: 'error'
    })
  async function get(subject: string, signal: AbortSignal) {
    const id = SubjectSchema.parse(subject)
    const response = await request(`${base}/${id}`, signal)
    const checkedAt = new Date().toISOString()
    if (response.status === 404)
      return { displayName: `Orca ${id}`, status: 'inactive' as const, checkedAt }
    if (!response.ok) throw new Error('Account directory unavailable')
    const account = AccountSchema.parse(await response.json())
    if (account.id !== id) throw new Error('Account directory identity mismatch')
    const name =
      account.user_metadata?.display_name?.trim() || account.user_metadata?.full_name?.trim()
    const email = account.email_confirmed_at && MemberEmailSchema.safeParse(account.email)
    const verifiedEmail = email && email.success ? email.data : undefined
    return {
      displayName: name?.slice(0, 200) || verifiedEmail || `Orca ${id}`,
      email: verifiedEmail,
      status: activeAccount(account) ? ('active' as const) : ('inactive' as const),
      checkedAt
    }
  }

  async function findByEmail(email: string) {
    const target = MemberEmailSchema.parse(email).toLowerCase()
    const url = new URL(base)
    url.searchParams.set('filter', target)
    url.searchParams.set('per_page', '100')
    const deadline = AbortSignal.timeout(10_000)
    for (let page = 1; ; page++) {
      url.searchParams.set('page', String(page))
      const response = await request(url, deadline)
      if (!response.ok) throw new Error('Account directory unavailable')
      const { users } = z
        .object({ users: z.array(AccountSchema).max(100) })
        .parse(await response.json())
      // GoTrue also matches partial emails and metadata. Only an exact confirmed email can receive access.
      const matches = users.filter(
        (account) =>
          account.email?.toLowerCase() === target &&
          account.email_confirmed_at &&
          activeAccount(account)
      )
      if (matches.length) return matches.length === 1 ? matches[0]?.id : undefined
      if (!response.headers.get('link')?.includes('rel="next"')) return undefined
    }
  }

  async function memberLabels(members: Subject[], includeEmail: boolean, signal: AbortSignal) {
    const labels: Record<string, string> = {}
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(3000)])
    const remaining = members.values()
    async function read() {
      for (const subject of remaining) {
        if (deadline.aborted) break
        const account = await get(subject, deadline).catch(() => undefined)
        if (account?.status === 'active') {
          if (includeEmail && account.email && account.email !== account.displayName) {
            labels[subject] = `${account.displayName} (${account.email})`
          } else if (!includeEmail && account.email === account.displayName) {
            labels[subject] = account.displayName.split('@')[0] || subject
          } else {
            labels[subject] = account.displayName
          }
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, members.length) }, read))
    return labels
  }

  return { get, findByEmail, memberLabels }
}
export type AccountDirectory = ReturnType<typeof createAccountDirectory>
