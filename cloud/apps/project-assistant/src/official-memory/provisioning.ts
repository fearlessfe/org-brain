import { createHash } from 'node:crypto'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { createCredentialCipher } from '../cloud-secrets/encrypted-credentials.js'
import type { OfficialMemoryConfiguration } from './configuration.js'
import type { OfficialServiceClient } from './service-client.js'

const Page = z.object({ items: z.array(z.record(z.unknown())), total: z.number() })
const User = z.object({ user_id: z.string(), encrypted_key: z.unknown() })

export async function provisionUser(options: {
  client: PoolClient
  config: OfficialMemoryConfiguration
  services: OfficialServiceClient
  subject: string
  signal: AbortSignal
}) {
  const { client, config, services, subject, signal } = options
  const cipher = createCredentialCipher(
    createHash('sha256').update(config.identitySeed).digest('hex')
  )
  const saved = await client.query<Record<string, unknown>>(
    'SELECT user_id,encrypted_key FROM project_assistant.tencent_proxy_users WHERE subject=$1',
    [subject]
  )
  if (saved.rows[0]) {
    const user = User.parse(saved.rows[0])
    return {
      userId: user.user_id,
      userKey: Buffer.from(
        cipher.open(config.serviceId, subject, 'tencent-user-key', user.encrypted_key)
      ).toString('utf8')
    }
  }
  const userId = `orca-${subject}`
  const existing = Page.parse(
    await services.request(
      'core',
      '/v3/meta/user/list',
      {
        user_ids: [userId],
        limit: 100,
        offset: 0
      },
      { signal }
    )
  )
  let userKey: string
  if (existing.items.some((item) => item.user_id === userId)) {
    userKey = z
      .object({ key_value: z.string().min(1) })
      .parse(
        await services.request(
          'core',
          '/v3/meta/user-key/create',
          { user_id: userId, name: 'Orca cloud agent' },
          { signal }
        )
      ).key_value
  } else {
    const created = z
      .object({ user_id: z.literal(userId), default_user_key: z.string().min(1) })
      .parse(
        await services.request(
          'core',
          '/v3/meta/user/create',
          { user_id: userId, username: userId },
          { signal }
        )
      )
    userKey = created.default_user_key
  }
  await client.query(
    'INSERT INTO project_assistant.tencent_proxy_users(subject,user_id,encrypted_key) VALUES($1,$2,$3)',
    [
      subject,
      userId,
      JSON.stringify(cipher.seal(config.serviceId, subject, 'tencent-user-key', userKey))
    ]
  )
  return { userId, userKey }
}

export async function findOrCreateMeta(options: {
  services: OfficialServiceClient
  entity: 'team' | 'agent' | 'task'
  userKey: string
  filter: Record<string, unknown>
  create: Record<string, unknown>
  name: string
  signal: AbortSignal
}) {
  const field = options.entity === 'task' ? 'title' : 'name'
  const page = Page.parse(
    await options.services.request(
      'core',
      `/v3/meta/${options.entity}/list`,
      {
        ...options.filter,
        limit: 100,
        offset: 0
      },
      { signal: options.signal, userKey: options.userKey }
    )
  )
  const found = page.items.filter((item) => item[field] === options.name)
  if (found.length > 1) throw new Error('Ambiguous Tencent memory identity')
  return (
    found[0] ??
    z.record(z.unknown()).parse(
      await options.services.request(
        'core',
        `/v3/meta/${options.entity}/create`,
        {
          ...options.create,
          [field]: options.name
        },
        { signal: options.signal, userKey: options.userKey }
      )
    )
  )
}
