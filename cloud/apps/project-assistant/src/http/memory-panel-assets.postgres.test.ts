import { createServer } from 'node:http'
import { getRequestListener } from '@hono/node-server'
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  createContextDatabase,
  contextIdentity as identity
} from '../../test-support/project-context-database.js'
import { createMemoryCoreWorkspaces } from '../project-memory/memory-core-workspaces.js'
import { createMemoryPanelGateway } from './memory-panel-gateway.js'

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'MemoryPanel fixed asset projection',
  () => {
    it('returns native flat asset details and omits another account private binding', async () => {
      const db = await createContextDatabase()
      const remote = new Hono()
      const server = createServer(getRequestListener(remote.fetch))
      try {
        const project = await db.project(identity)
        const teamId = `orca-project-assistant-${project.id}`
        const agentId = `project-assistant:${project.id}`
        remote.post('*', async (c) => {
          let data: unknown = {}
          const path = c.req.path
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
          if (path === '/v3/meta/agent/get')
            data = { agent_id: agentId, team_id: teamId, visibility: 'team' }
          if (path === '/v3/meta/agent-fixed-asset/list')
            data = {
              total: 2,
              items: [
                { binding_id: 'binding-mine', agent_id: agentId, asset_id: 'mine' },
                { binding_id: 'binding-theirs', agent_id: agentId, asset_id: 'theirs' }
              ]
            }
          if (path === '/v3/meta/asset/get') {
            const { asset_id: assetId } = z
              .object({ asset_id: z.string() })
              .parse(await c.req.json())
            data = {
              asset_id: assetId,
              team_id: teamId,
              owner_user_id: assetId === 'mine' ? identity.subject : 'another-account',
              name: assetId === 'mine' ? 'My workspace memory' : 'Private other memory',
              status: 'active',
              visibility: 'private',
              asset_type: 'chat_memory'
            }
          }
          return c.json({ code: 0, data })
        })
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
        const address = server.address()
        if (!address || typeof address === 'string')
          throw new Error('Missing asset fixture listener')
        const gatewayKey = 'fixture-panel-separate-credential-12345'
        const app = createMemoryPanelGateway({
          pool: db.applicationPool,
          core: createMemoryCoreWorkspaces({
            url: `http://127.0.0.1:${address.port}`,
            apiKey: 'fixture-core-credential',
            serviceId: 'asset-test',
            panelGatewayKey: gatewayKey,
            recallMode: 'keyword'
          }),
          directory: async () => ({
            displayName: 'Orca',
            status: 'active',
            checkedAt: new Date().toISOString()
          }),
          verifier: { verifyAccessToken: async () => ({ kind: 'ok', value: identity }) },
          issuer: identity.issuer
        })
        const response = await app.request(
          '/internal/memory-panel/v3/meta/agent-fixed-asset/list-with-detail',
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${gatewayKey}`,
              'x-tdai-service-id': 'asset-test',
              'x-tdai-user-key': 'fixture-user-key',
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ agent_id: agentId })
          }
        )
        expect(response.status).toBe(200)
        const result = z
          .object({
            data: z.object({ total: z.number(), items: z.array(z.record(z.string(), z.unknown())) })
          })
          .parse(await response.json())
        expect(result.data.total).toBe(1)
        expect(result.data.items).toEqual([
          expect.objectContaining({
            binding_id: 'binding-mine',
            asset_id: 'mine',
            name: 'My workspace memory',
            status: 'active',
            visibility: 'private',
            asset_type: 'chat_memory'
          })
        ])
        expect(result.data.items[0]).not.toHaveProperty('asset')
        expect(JSON.stringify(result)).not.toContain('Private other memory')
      } finally {
        if (server.listening)
          await new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve()))
          )
        await db.close()
      }
    })
  }
)
