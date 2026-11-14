import { createHash, timingSafeEqual } from 'node:crypto'
import { API_PREFIX, IdentitySchema, SubjectSchema } from '@orca-cloud/project-assistant-contract'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { Pool } from 'pg'
import { z } from 'zod'
import { createAuthBoundary, type AuthEnvironment } from './auth-boundary.js'
import type { IdentityVerifier } from '../identity/supabase-identity.js'
import type { createAccountDirectory } from '../identity/account-directory.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { getContextVersion } from '../project-context/context-versions.js'
import { verifyMemoryRecords } from '../project-memory/memory-recall.js'
import { readMemoryInventory } from '../project-memory/memory-core-records.js'
import {
  PanelAuthSchema,
  PanelBodySchema,
  PanelPaginationSchema,
  redactPanelCredentials,
  type PanelCore
} from '../project-memory/memory-panel-core.js'
import {
  panelReadMetadata,
  readPanelMemberships
} from '../project-memory/memory-panel-authority.js'

function authorizedGateway(header: string | undefined, key: string) {
  const digest = (value: string) => createHash('sha256').update(value).digest()
  return timingSafeEqual(digest(header ?? ''), digest(`Bearer ${key}`))
}
const QuerySchema = z.object({
  team_id: z.string(),
  agent_id: z.string(),
  session_id: z.string().optional()
})

export function createMemoryPanelGateway(options: {
  pool: Pool
  core: PanelCore
  directory: ReturnType<typeof createAccountDirectory>
  verifier: IdentityVerifier
  issuer: string
}) {
  const app = new Hono<AuthEnvironment>()
  const { core, pool, directory } = options
  const gatewayKey = z.string().min(32).parse(core.config.panelGatewayKey)
  if (gatewayKey === core.config.apiKey)
    throw new Error('Panel requires a separate gateway credential')
  app.use('/internal/memory-panel/*', bodyLimit({ maxSize: 65_536 }))
  app.post('/internal/memory-panel/v3/*', async (c) => {
    c.header('Cache-Control', 'no-store')
    const envelope = (code: number, data: unknown) => ({
      code,
      data,
      message: code === 0 ? 'OK' : 'Orca panel access unavailable'
    })
    if (
      !authorizedGateway(c.req.header('Authorization'), gatewayKey) ||
      c.req.header('x-tdai-service-id') !== core.config.serviceId
    )
      return c.json(envelope(401, null), 401)
    let principalChecked = false
    try {
      const body = PanelBodySchema.parse(await c.req.json())
      const path = c.req.path.slice('/internal/memory-panel'.length)
      const key = z
        .string()
        .min(1)
        .max(4096)
        .parse(path === '/v3/meta/auth/verify' ? body.user_key : c.req.header('x-tdai-user-key'))
      const signal = c.req.raw.signal
      const auth = PanelAuthSchema.parse(
        await core.request('/v3/meta/auth/verify', { user_key: key }, signal)
      )
      const subject = SubjectSchema.parse(auth.user.user_id)
      if ((await directory(subject, signal)).status !== 'active')
        return c.json(envelope(403, null), 403)
      const memberships = await readPanelMemberships(pool, subject)
      if (memberships.length === 0) return c.json(envelope(403, null), 403)
      principalChecked = true
      const before = JSON.stringify(
        memberships.map(({ projectId, role, owner, status }) => ({
          projectId,
          role,
          owner,
          status
        }))
      )
      let data: unknown
      if (path === '/v3/meta/auth/verify') data = auth
      else if (path.startsWith('/v3/meta/'))
        data = await panelReadMetadata(
          { pool, core, subject, userKey: key, memberships, signal },
          path.slice('/v3/meta/'.length),
          body
        )
      else if (path === '/v3/conversation/query') {
        const query = QuerySchema.parse(body)
        const member = memberships.find(
          (item) => `${core.config.teamPrefix}${item.projectId}` === query.team_id
        )
        if (!member || query.agent_id !== `project-assistant:${member.projectId}`)
          return c.json(envelope(403, null), 403)
        const identity = IdentitySchema.parse({
          kind: 'project-assistant-user',
          issuer: options.issuer,
          subject
        })
        const inventory = await readMemoryInventory({
          config: core.config,
          request: core.request,
          scope: { subject, projectId: member.projectId },
          signal,
          sessionId: query.session_id
        })
        const messages = await domainTransaction(pool, async (client) => {
          const transaction = { client, identity, projectId: member.projectId }
          const context = await getContextVersion(transaction)
          const retained = []
          for (const item of inventory) {
            if (
              await verifyMemoryRecords({
                ...transaction,
                records: [item.decoded.record],
                version: context.version
              })
            )
              retained.push(item.message)
          }
          return retained
        })
        const { limit, offset } = PanelPaginationSchema.parse(body)
        data = { messages: messages.slice(offset, offset + limit), total: messages.length }
      } else return c.json(envelope(403, null), 403)
      const after = await readPanelMemberships(pool, subject)
      if (
        before !==
          JSON.stringify(
            after.map(({ projectId, role, owner, status }) => ({ projectId, role, owner, status }))
          ) ||
        (await directory(subject, signal)).status !== 'active'
      )
        return c.json(envelope(403, null), 403)
      return c.json(envelope(0, redactPanelCredentials(data)))
    } catch {
      return c.json(envelope(principalChecked ? 403 : 503, null), principalChecked ? 403 : 503)
    }
  })
  app.get(
    `${API_PREFIX}/memory-panel/session`,
    createAuthBoundary({ verifier: options.verifier }),
    async (c) => {
      const subject = c.get('identity').subject
      if (
        (await directory(subject, c.req.raw.signal)).status !== 'active' ||
        (await readPanelMemberships(pool, subject)).length === 0
      )
        return c.json({ error: 'Memory panel access denied' }, 403)
      const key = await core.userKey(subject, c.req.raw.signal)
      return c.json({ instanceId: core.config.serviceId, ...key })
    }
  )
  return app
}
