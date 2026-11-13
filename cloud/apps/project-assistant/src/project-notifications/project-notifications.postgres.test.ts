import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Pool } from 'pg'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { API_PREFIX, IdentitySchema, type Result } from '@orca-cloud/project-assistant-contract'
import { createTestDatabase } from '../../test-support/project-database.js'
import { createProjectDomain } from '../project-domain/project-domain.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { createRealtimeNotificationRoutes } from '../http/realtime-notifications.js'
import { createProjectNotifications, recordProjectChange } from './project-changes.js'
import { createRealtimePublisher } from './realtime-publisher.js'

const identity = IdentitySchema.parse({
  kind: 'project-assistant-user',
  issuer: 'http://localhost/auth/v1',
  subject: randomUUID()
})
const other = IdentitySchema.parse({ ...identity, subject: randomUUID() })
function ok<T>(result: Result<T>) {
  if (result.kind === 'error') throw new Error(result.error.code)
  return result.value
}
const sql = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'P12 real PostgreSQL notifications',
  () => {
    let database: Awaited<ReturnType<typeof createTestDatabase>>
    let domain: ReturnType<typeof createProjectDomain>
    let notifications: ReturnType<typeof createProjectNotifications>
    const policySuffix = randomUUID().replaceAll('-', '')
    const authenticatedRole = `p12_authenticated_${policySuffix}`
    const anonymousRole = `p12_anon_${policySuffix}`
    beforeAll(async () => {
      database = await createTestDatabase()
      await database.migrate()
      await database.grantRuntime()
      domain = createProjectDomain({
        pool: database.applicationPool,
        assertProjectCanArchive: async () => {}
      })
      notifications = createProjectNotifications({ pool: database.applicationPool })
    })
    afterAll(async () => {
      await database?.close()
      const admin = new Pool({
        connectionString: process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL,
        max: 1
      })
      try {
        await admin.query(`DROP ROLE IF EXISTS "${authenticatedRole}"`)
        await admin.query(`DROP ROLE IF EXISTS "${anonymousRole}"`)
      } finally {
        await admin.end()
      }
    })
    async function project() {
      return ok(
        await domain.createProject({
          identity,
          input: { requestId: randomUUID(), name: 'P12 isolated project' }
        })
      )
    }

    it('serializes concurrent records, retains order and hides rolled back writes', async () => {
      const p = await project()
      await Promise.all(
        Array.from({ length: 8 }, () =>
          domainTransaction(database.applicationPool, (client) =>
            recordProjectChange({ client, projectId: p.id, kind: 'context' })
          )
        )
      )
      await expect(
        domainTransaction(database.applicationPool, async (client) => {
          await recordProjectChange({ client, projectId: p.id, kind: 'turn' })
          throw new Error('Abort transaction')
        })
      ).rejects.toThrow('Abort transaction')
      const page = ok(await notifications.read({ identity, input: { projectId: p.id, after: 0 } }))
      expect(page.items.map((item) => item.sequence)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
      expect(
        page.items.every((item) => Object.keys(item).sort().join() === 'kind,projectId,sequence')
      ).toBe(true)
      await domainTransaction(database.applicationPool, (client) =>
        recordProjectChange({ client, projectId: p.id, kind: 'turn' })
      )
      expect(
        ok(await notifications.read({ identity, input: { projectId: p.id, after: 8 } })).items[0]
          ?.sequence
      ).toBe(9)
    })

    it('pages the durable history and rejects future cursors and revoked or foreign accounts', async () => {
      const p = await project()
      await domainTransaction(database.applicationPool, async (client) => {
        for (let i = 0; i < 102; i++)
          await recordProjectChange({ client, projectId: p.id, kind: 'turn' })
      })
      const first = ok(await notifications.read({ identity, input: { projectId: p.id, after: 0 } }))
      expect(first.items).toHaveLength(100)
      expect(first.hasMore).toBe(true)
      expect(
        ok(
          await notifications.read({ identity, input: { projectId: p.id, after: 100 } })
        ).items.map((item) => item.sequence)
      ).toEqual([101, 102])
      expect(
        await notifications.read({ identity, input: { projectId: p.id, after: 103 } })
      ).toMatchObject({ kind: 'error', error: { code: 'cursor-expired' } })
      expect(
        await notifications.read({ identity: other, input: { projectId: p.id, after: 0 } })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      await database.pool.query(
        "UPDATE project_assistant.project_members SET status = 'revoked' WHERE project_id = $1",
        [p.id]
      )
      expect(
        await notifications.read({ identity, input: { projectId: p.id, after: 100 } })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    })

    it('detects a missing history entry instead of advancing the read cursor', async () => {
      const p = await project()
      await domainTransaction(database.applicationPool, async (client) => {
        for (let i = 0; i < 3; i++)
          await recordProjectChange({ client, projectId: p.id, kind: 'plan' })
      })
      await database.pool.query(
        'DELETE FROM project_assistant.project_changes WHERE project_id = $1 AND sequence = 2',
        [p.id]
      )
      expect(
        await notifications.read({ identity, input: { projectId: p.id, after: 0 } })
      ).toMatchObject({ kind: 'error', error: { code: 'cursor-expired' } })
    })

    it('uses the HTTP boundary identity and rejects forged body fields', async () => {
      const p = await project()
      const routes = createRealtimeNotificationRoutes({
        notifications,
        authBoundary: async (c, next) => {
          c.set('identity', identity)
          await next()
        }
      })
      const app = new Hono().route('/', routes)
      const post = (body: unknown) =>
        app.request(`${API_PREFIX}/projects/${p.id}/changes`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body)
        })
      expect((await post({ after: 0 })).status).toBe(200)
      expect((await post({ after: 0, subject: other.subject })).status).toBe(400)
      expect((await post({ after: '0' })).status).toBe(400)
    })

    it('publishes only committed metadata privately and retries a failed delivery', async () => {
      await database.pool.query(
        'UPDATE project_assistant.project_changes SET published_at = clock_timestamp()'
      )
      const p = await project()
      const received: unknown[] = []
      const hosts: (string | undefined)[] = []
      let status = 503
      const server = createServer(async (request, response) => {
        hosts.push(request.headers.host)
        const chunks: Buffer[] = []
        for await (const chunk of request)
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
        received.push(JSON.parse(Buffer.concat(chunks).toString()))
        response.writeHead(status).end()
      })
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Missing fixture address')
      const publisher = createRealtimePublisher({
        pool: database.applicationPool,
        config: {
          publishUrl: `http://127.0.0.1:${address.port}/api/broadcast`,
          serviceRoleKey: 'p12-test-only',
          tenantHost: 'realtime-dev',
          allowInsecureHttp: true
        }
      })
      const signal = new AbortController().signal
      try {
        const client = await database.applicationPool.connect()
        try {
          await client.query('BEGIN')
          await recordProjectChange({ client, projectId: p.id, kind: 'context' })
          expect(await publisher.flush({ signal })).toEqual({ published: 0 })
          await client.query('COMMIT')
        } finally {
          client.release()
        }
        await expect(publisher.flush({ signal })).rejects.toMatchObject({
          detail: { code: 'service-unavailable' }
        })
        status = 202
        expect(await publisher.flush({ signal })).toEqual({ published: 1 })
        expect(await publisher.flush({ signal })).toEqual({ published: 0 })
        expect(hosts).toEqual(['realtime-dev', 'realtime-dev'])
        expect(received).toEqual(
          [1, 2].map(() => ({
            messages: [
              {
                topic: `project-assistant:project:${p.id}`,
                event: 'project-change',
                private: true,
                payload: { projectId: p.id, sequence: 1, kind: 'context' }
              }
            ]
          }))
        )
      } finally {
        server.closeAllConnections()
        await new Promise<void>((resolve) => server.close(() => resolve()))
      }
    })

    it('does not permit rewriting a committed notification payload', async () => {
      const p = await project()
      await domainTransaction(database.applicationPool, (client) =>
        recordProjectChange({ client, projectId: p.id, kind: 'context' })
      )
      await expect(
        database.applicationPool.query(
          "UPDATE project_assistant.project_changes SET kind = 'plan' WHERE project_id = $1",
          [p.id]
        )
      ).rejects.toMatchObject({ code: '23514' })
    })

    it('enforces actual SQL policies against cross-project reads and client broadcasts, including broad existing policies', async () => {
      const admin = new Pool({
        connectionString: process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL,
        max: 1
      })
      const role = new URL(database.migrationUrl).username
      if (!/^p02_migration_[a-f0-9]+$/.test(role)) throw new Error('Unexpected test role')
      try {
        await admin.query(`CREATE ROLE "${authenticatedRole}" NOLOGIN`)
        await admin.query(`CREATE ROLE "${anonymousRole}" NOLOGIN`)
        await admin.query(`GRANT "${authenticatedRole}", "${anonymousRole}" TO "${role}"`)
      } finally {
        await admin.end()
      }
      await database.pool.query(`
      CREATE SCHEMA auth; CREATE SCHEMA realtime;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT (current_setting('request.jwt.claims', true)::jsonb->>'sub')::uuid $$;
      CREATE FUNCTION realtime.topic() RETURNS text LANGUAGE sql STABLE AS
        $$ SELECT current_setting('realtime.topic', true) $$;
      CREATE TABLE realtime.messages(topic text, extension text);
      ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
      GRANT USAGE ON SCHEMA auth, realtime TO "${authenticatedRole}", "${anonymousRole}";
      GRANT SELECT, INSERT ON realtime.messages TO "${authenticatedRole}", "${anonymousRole}";
      CREATE POLICY existing_receive ON realtime.messages FOR SELECT TO PUBLIC USING (true);
      CREATE POLICY existing_send ON realtime.messages FOR INSERT TO PUBLIC WITH CHECK (true);
    `)
      const policy = sql('../postgres/realtime/project-notifications-policy.sql')
        .replaceAll(/\bauthenticated\b/g, `"${authenticatedRole}"`)
        .replaceAll(/\banon\b/g, `"${anonymousRole}"`)
      await database.pool.query(policy)
      await database.pool.query(policy)
      const p = await project()
      const another = await project()
      const topic = `project-assistant:project:${p.id}`
      await database.pool.query(
        "INSERT INTO realtime.messages VALUES ($1, 'broadcast'), ($2, 'broadcast')",
        [topic, `project-assistant:project:${another.id}`]
      )
      async function allowed(subject: string) {
        return domainTransaction(database.pool, async (client) => {
          await client.query(`SET LOCAL ROLE "${authenticatedRole}"`)
          await client.query(
            "SELECT set_config('request.jwt.claims', $1, true), set_config('realtime.topic', $2, true)",
            [JSON.stringify({ sub: subject }), topic]
          )
          return (await client.query('SELECT topic FROM realtime.messages')).rows
        })
      }
      expect(await allowed(identity.subject)).toEqual([{ topic }])
      expect(await allowed(other.subject)).toEqual([])
      expect(
        await domainTransaction(database.pool, async (client) => {
          await client.query(`SET LOCAL ROLE "${anonymousRole}"`)
          await client.query("SELECT set_config('realtime.topic', $1, true)", [topic])
          return (await client.query('SELECT topic FROM realtime.messages')).rows
        })
      ).toEqual([])
      await expect(
        domainTransaction(database.pool, async (client) => {
          await client.query(`SET LOCAL ROLE "${authenticatedRole}"`)
          await client.query("SELECT set_config('realtime.topic', 'unrelated', true)")
          await client.query("INSERT INTO realtime.messages VALUES ($1, 'broadcast')", [topic])
        })
      ).rejects.toMatchObject({ code: '42501' })
      await database.pool.query(
        "UPDATE project_assistant.project_members SET status = 'revoked' WHERE project_id = $1",
        [p.id]
      )
      expect(await allowed(identity.subject)).toEqual([])
    })
  }
)
