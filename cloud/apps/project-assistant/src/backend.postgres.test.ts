import { randomBytes, randomUUID } from 'node:crypto'
import { API_PREFIX, OperationSchemas } from '@orca-cloud/project-assistant-contract'
import { SignJWT } from 'jose'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase } from '../test-support/project-database.js'
import { loadConfig } from './config.js'
import { startServer } from './server.js'

const issuer = 'http://localhost:18900/auth/v1'
const secret = randomBytes(32).toString('hex')
const owner = randomUUID()
const outsider = randomUUID()

async function accessToken(subject: string) {
  return new SignJWT({
    role: 'authenticated',
    is_anonymous: false,
    session_id: randomUUID()
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(subject)
    .setIssuer(issuer)
    .setAudience('authenticated')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(secret))
}

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'P01/P02 authenticated PostgreSQL HTTP service',
  () => {
    let database: Awaited<ReturnType<typeof createTestDatabase>>
    let service: Awaited<ReturnType<typeof startServer>>
    let base: string
    let ownerToken: string
    let outsiderToken: string

    function config(databaseUrl: string) {
      return {
        ...loadConfig({
          PROJECT_ASSISTANT_DATABASE_URL: databaseUrl,
          PROJECT_ASSISTANT_AUTH_ISSUER: issuer,
          PROJECT_ASSISTANT_AUTH_AUDIENCE: 'authenticated',
          PROJECT_ASSISTANT_AUTH_JWT_SECRET: secret
        }),
        port: 0
      }
    }

    async function call(operation: string, input: unknown, token = ownerToken) {
      const response = await fetch(`${base}${API_PREFIX}/operations/${operation}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(input)
      })
      const body: unknown = await response.json()
      return { status: response.status, body }
    }

    beforeAll(async () => {
      database = await createTestDatabase()
      await expect(startServer(config(database.runtimeUrl))).rejects.toThrow('runtime database')
      expect(
        (await database.pool.query("SELECT to_regnamespace('project_assistant') AS schema")).rows
      ).toEqual([{ schema: null }])
      await database.migrate()
      service = await startServer(config(database.runtimeUrl))
      const address = service.server.address()
      if (!address || typeof address === 'string') throw new Error('Expected TCP listener')
      base = `http://127.0.0.1:${address.port}`
      ownerToken = await accessToken(owner)
      outsiderToken = await accessToken(outsider)
    })

    afterAll(async () => {
      if (service) await Promise.all([service.stop(), service.stop()])
      await database?.close()
    })

    it('keeps health public but rejects missing or invalid identity before domain access', async () => {
      expect((await fetch(`${base}/healthz`)).status).toBe(200)
      expect(await call('listProjects', {}, '')).toMatchObject({
        status: 401,
        body: { error: { code: 'unauthenticated' } }
      })
      expect(await call('listProjects', {}, 'not-a-token')).toMatchObject({ status: 401 })
      expect(await call('listProjects', { limit: 10 })).toEqual({
        status: 200,
        body: { items: [], nextCursor: null }
      })
    })

    it('rejects a migration owner as the runtime identity', async () => {
      await expect(startServer(config(database.migrationUrl))).rejects.toThrow('runtime database')
    })

    it('rejects forged identity fields, invalid domain values and malformed JSON', async () => {
      expect(
        await call('createProject', { requestId: randomUUID(), name: 'Forged', subject: outsider })
      ).toMatchObject({ status: 400, body: { error: { code: 'invalid-input' } } })
      expect(await call('createProject', { requestId: 'bad', name: '' })).toMatchObject({
        status: 400
      })
      const response = await fetch(`${base}${API_PREFIX}/operations/createProject`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: '{broken'
      })
      expect(response.status).toBe(400)
    })

    it('persists idempotent creation and isolates accounts across all six operations', async () => {
      const input = { requestId: randomUUID(), name: 'Standalone HTTP project' }
      const created = await Promise.all([
        call('createProject', input),
        call('createProject', input)
      ])
      expect(created[0]).toEqual(created[1])
      expect(created[0]?.status).toBe(200)
      const project = OperationSchemas.createProject.output.parse(created[0]?.body)
      expect(project.owner).toBe(owner)
      expect(await call('createProject', { ...input, name: 'Different' })).toMatchObject({
        status: 409,
        body: { error: { code: 'idempotency-conflict' } }
      })
      expect(await call('listProjects', { limit: 10 }, outsiderToken)).toEqual({
        status: 200,
        body: { items: [], nextCursor: null }
      })
      const rename = {
        requestId: randomUUID(),
        projectId: project.id,
        expectedRevision: project.revision,
        change: { kind: 'rename', name: 'Renamed over HTTP' }
      }
      expect(await call('updateProject', rename, outsiderToken)).toMatchObject({ status: 404 })
      const renamed = await call('updateProject', rename)
      expect(renamed).toMatchObject({
        status: 200,
        body: { name: 'Renamed over HTTP', revision: 2 }
      })
      expect(await call('updateProject', { ...rename, requestId: randomUUID() })).toMatchObject({
        status: 409,
        body: { error: { code: 'version-conflict' } }
      })
      const conversation = OperationSchemas.createConversation.output.parse(
        (
          await call('createConversation', {
            requestId: randomUUID(),
            projectId: project.id,
            title: 'Discussion'
          })
        ).body
      )
      expect(await call('listConversations', { projectId: project.id, limit: 10 })).toMatchObject({
        status: 200,
        body: {
          items: [
            { title: 'Workspace agent', projectId: project.id },
            { title: 'General', projectId: project.id },
            conversation
          ]
        }
      })
      expect(
        await call('listConversations', { projectId: project.id, limit: 10 }, outsiderToken)
      ).toMatchObject({ status: 404 })
      expect(await call('listMessages', { conversationId: conversation.id, limit: 10 })).toEqual({
        status: 200,
        body: { items: [], nextCursor: null }
      })
      expect(
        await call('listMessages', { conversationId: conversation.id, limit: 10 }, outsiderToken)
      ).toMatchObject({ status: 404 })
      expect(
        await call('updateProject', {
          requestId: randomUUID(),
          projectId: project.id,
          expectedRevision: 2,
          change: { kind: 'archive' }
        })
      ).toMatchObject({ status: 200, body: { status: 'archived', revision: 3 } })
      expect(
        OperationSchemas.listProjects.output.parse((await call('listProjects', { limit: 10 })).body)
          .items
      ).toMatchObject([{ id: project.id, status: 'archived', revision: 3 }])
    })
  }
)
