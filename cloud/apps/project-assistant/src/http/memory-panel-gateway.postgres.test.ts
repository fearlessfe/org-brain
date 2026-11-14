import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { getRequestListener } from '@hono/node-server'
import { API_PREFIX, IdentitySchema } from '@orca-cloud/project-assistant-contract'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createContextDatabase } from '../../test-support/project-context-database.js'
import { createAccountDirectory } from '../identity/account-directory.js'
import { createMemoryCoreWorkspaces } from '../project-memory/memory-core-workspaces.js'
import { createMemoryPanelGateway } from './memory-panel-gateway.js'

const identity = IdentitySchema.parse({
  kind: 'project-assistant-user',
  issuer: 'http://localhost/auth/v1',
  subject: randomUUID()
})
const gatewayKey = 'fixture-panel-gateway-credential-12345'
const coreKey = 'fixture-core-service-credential-12345'
const BodySchema = z.record(z.string(), z.unknown())
type Body = z.infer<typeof BodySchema>

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'MemoryPanel business authority',
  () => {
    let db: Awaited<ReturnType<typeof createContextDatabase>>
    let server: ReturnType<typeof createServer>
    let app: ReturnType<typeof createMemoryPanelGateway>
    let first: string
    let second: string
    let foreign: string
    let entities: Map<string, Body>
    let listed: Body[]
    let calls: { path: string; body: Body }[]
    let account: 'active' | 'banned' | 'deleted' | 'outage'
    let beforeReply: (path: string) => Promise<void>
    const team = (id: string) => `orca-project-assistant-${id}`
    beforeEach(async () => {
      db = await createContextDatabase()
      first = (await db.project(identity)).id
      second = (await db.project(identity)).id
      foreign = (await db.project(IdentitySchema.parse({ ...identity, subject: randomUUID() }))).id
      entities = new Map()
      listed = []
      calls = []
      account = 'active'
      beforeReply = async () => {}
      const remote = new Hono()
      remote.get('/admin/users/:id', (c) => {
        if (account === 'outage') return c.json({ error: 'private upstream failure' }, 503)
        if (account === 'deleted') return c.json({ error: 'not found' }, 404)
        return c.json({
          id: c.req.param('id'),
          banned_until: account === 'banned' ? '2099-01-01T00:00:00Z' : null
        })
      })
      remote.post('*', async (c) => {
        const path = c.req.path
        const body = BodySchema.parse(await c.req.json())
        calls.push({ path, body })
        await beforeReply(path)
        let data: unknown = {}
        if (path === '/v3/meta/auth/verify')
          data = {
            valid: true,
            user: {
              user_id: identity.subject,
              user_type: 'normal',
              username: 'Orca',
              created_at: new Date().toISOString()
            }
          }
        if (path === '/v3/meta/team/get') data = { team_id: body.team_id, name: 'Workspace' }
        if (path === '/v3/meta/agent/get') data = entities.get(z.string().parse(body.agent_id))
        if (path === '/v3/meta/asset/get') data = entities.get(z.string().parse(body.asset_id))
        if (path.endsWith('/list') || path.endsWith('/list-accessible'))
          data = { items: listed, total: listed.length }
        if (path === '/v3/conversation/query') data = { messages: [], total: 0 }
        if (path === '/v3/internal/orca-workspace/user-key')
          data = { user_id: identity.subject, user_key: 'fixture-user-key' }
        return c.json({ code: 0, data })
      })
      server = createServer(getRequestListener(remote.fetch))
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Missing fixture listener')
      const url = `http://127.0.0.1:${address.port}`
      app = createMemoryPanelGateway({
        pool: db.applicationPool,
        core: createMemoryCoreWorkspaces({
          url,
          apiKey: coreKey,
          serviceId: 'orca-panel-test',
          panelGatewayKey: gatewayKey,
          recallMode: 'keyword'
        }),
        directory: createAccountDirectory({ url, apiKey: coreKey }),
        verifier: { verifyAccessToken: async () => ({ kind: 'ok', value: identity }) },
        issuer: identity.issuer
      })
    })
    afterEach(async () => {
      if (server)
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve()))
        )
      await db?.close()
    })
    function request(path: string, body: Body = {}, key = gatewayKey) {
      return app.request(`/internal/memory-panel/v3/${path}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'x-tdai-service-id': 'orca-panel-test',
          'x-tdai-user-key': 'fixture-user-key',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body)
      })
    }

    it('requires the isolated gateway credential and exposes only authorized workspaces', async () => {
      expect((await request('meta/team/list', {}, coreKey)).status).toBe(401)
      const response = await request('meta/team/list')
      expect(response.status).toBe(200)
      const result = z
        .object({
          data: z.object({ items: z.array(z.object({ team_id: z.string() })), total: z.number() })
        })
        .parse(await response.json())
      expect(new Set(result.data.items.map((item) => item.team_id))).toEqual(
        new Set([team(first), team(second)])
      )
      expect(result.data.total).toBe(2)
      expect((await request('meta/team/get', { team_id: team(foreign) })).status).toBe(403)
      expect(calls.some((call) => call.path === '/v3/meta/team/get')).toBe(false)
      expect((await request('meta/team/get', { team_id: team(second) })).status).toBe(200)
    })

    it('denies organizational, asset, internal and memory mutations even for the owner', async () => {
      for (const path of [
        'meta/team-member/add',
        'meta/team-member/remove',
        'meta/asset/update',
        'meta/task/create',
        'meta/task/update',
        'meta/acl/set',
        'conversation/add',
        'conversation/delete',
        'internal/orca-workspace/reconcile'
      ]) {
        expect((await request(path, { team_id: team(first), user_id: randomUUID() })).status).toBe(
          403
        )
      }
      expect(calls.every((call) => call.path === '/v3/meta/auth/verify')).toBe(true)
    })

    it.each([
      ['task', 'creator_user_id'],
      ['participation-log', 'user_id']
    ] as const)(
      'forces %s user scope and filters other users and workspaces',
      async (action, field) => {
        const other = randomUUID()
        listed = [
          { task_id: 'mine', team_id: team(first), [field]: identity.subject },
          { task_id: 'theirs', team_id: team(first), [field]: other },
          { task_id: 'foreign', team_id: team(foreign), [field]: identity.subject },
          { task_id: 'other-workspace', team_id: team(second), [field]: identity.subject }
        ]
        const response = await request(`meta/${action}/list`, {
          team_id: team(first),
          [field]: other
        })
        expect(response.status).toBe(200)
        expect(await response.json()).toMatchObject({
          data: { total: 1, items: [{ task_id: 'mine' }] }
        })
        expect(calls.find((call) => call.path === `/v3/meta/${action}/list`)?.body).toMatchObject({
          team_id: team(first),
          [field]: identity.subject
        })
        const forwarded = calls.filter((call) => call.path === `/v3/meta/${action}/list`).length
        expect((await request(`meta/${action}/list`, { team_id: team(foreign) })).status).toBe(403)
        expect(calls.filter((call) => call.path === `/v3/meta/${action}/list`)).toHaveLength(
          forwarded
        )
      }
    )

    it('forces L0 inventory to the authenticated account and selected workspace', async () => {
      const response = await request('conversation/query', {
        team_id: team(first),
        agent_id: `project-assistant:${first}`,
        user_id: randomUUID()
      })
      expect(response.status).toBe(200)
      expect(calls.find((call) => call.path === '/v3/conversation/query')?.body).toMatchObject({
        team_id: team(first),
        agent_id: `project-assistant:${first}`,
        user_id: identity.subject
      })
      expect(
        (
          await request('conversation/query', {
            team_id: team(foreign),
            agent_id: `project-assistant:${foreign}`
          })
        ).status
      ).toBe(403)
      expect(
        (
          await request('conversation/query', {
            team_id: team(first),
            agent_id: `project-assistant:${second}`
          })
        ).status
      ).toBe(403)
    })

    it('blocks cross-workspace entities and filters private metadata and credentials', async () => {
      entities.set('foreign-agent', { team_id: team(foreign), visibility: 'team' })
      entities.set('foreign-asset', { team_id: team(foreign), visibility: 'team' })
      entities.set('private-asset', {
        team_id: team(first),
        owner_user_id: randomUUID(),
        visibility: 'private'
      })
      expect((await request('meta/agent/get', { agent_id: 'foreign-agent' })).status).toBe(403)
      expect((await request('meta/asset/get', { asset_id: 'foreign-asset' })).status).toBe(403)
      expect((await request('meta/asset/get', { asset_id: 'private-asset' })).status).toBe(403)
      listed = [
        {
          asset_id: 'mine',
          team_id: team(first),
          owner_user_id: identity.subject,
          visibility: 'private',
          metadata: { api_key: 'private-value', description: 'Visible' }
        },
        {
          asset_id: 'theirs',
          team_id: team(first),
          owner_user_id: randomUUID(),
          visibility: 'private'
        },
        { asset_id: 'foreign', team_id: team(foreign), visibility: 'team' }
      ]
      const response = await request('meta/asset/list', { team_id: team(first) })
      const text = await response.text()
      expect(text).toContain('mine')
      expect(text).not.toContain('theirs')
      expect(text).not.toContain('foreign')
      expect(text).not.toContain('private-value')
      expect(JSON.parse(text)).toMatchObject({ data: { total: 1 } })
    })

    it('denies a response when membership is revoked during the Core read', async () => {
      beforeReply = async (path) => {
        if (path === '/v3/meta/team/get')
          await db.pool.query(
            "UPDATE project_assistant.project_members SET status='revoked' WHERE project_id=$1 AND subject=$2",
            [first, identity.subject]
          )
      }
      expect((await request('meta/team/get', { team_id: team(first) })).status).toBe(403)
      expect((await request('meta/team/get', { team_id: team(second) })).status).toBe(200)
    })

    it('denies banned/deleted accounts and directory outages without exposing upstream details', async () => {
      for (const state of ['banned', 'deleted', 'outage'] as const) {
        account = state
        const response = await request('meta/team/list')
        expect(response.status).toBe(state === 'outage' ? 503 : 403)
        const text = await response.text()
        expect(text).not.toContain(coreKey)
        expect(text).not.toContain('private upstream')
      }
      account = 'active'
      const session = await app.request(`${API_PREFIX}/memory-panel/session`, {
        headers: { Authorization: 'Bearer fixture-auth-token' }
      })
      expect(session.status).toBe(200)
      expect(await session.json()).toMatchObject({
        instanceId: 'orca-panel-test',
        user_id: identity.subject
      })
    })
  }
)
