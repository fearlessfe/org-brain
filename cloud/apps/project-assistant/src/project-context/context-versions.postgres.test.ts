import { randomUUID } from 'node:crypto'
import {
  API_PREFIX,
  OperationSchemas,
  type ContextPatch
} from '@orca-cloud/project-assistant-contract'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createContextDatabase,
  contextIdentity as identity,
  otherContextIdentity as other,
  contextOk as ok
} from '../../test-support/project-context-database.js'
import { createContextRoutes } from '../http/context-routes.js'
import { visibleTencentRecall } from '../official-memory/visible-recall.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { getContextVersion } from './context-versions.js'
import { createContextDomain } from './context-domain.js'

const patch: ContextPatch = [
  { kind: 'add', category: 'constraint', text: 'Web only', source: { kind: 'manual' } }
]

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'P06 real PostgreSQL context versions',
  () => {
    let database: Awaited<ReturnType<typeof createContextDatabase>>
    beforeAll(async () => {
      database = await createContextDatabase()
    })
    afterAll(async () => {
      await database?.close()
    })
    const get = (projectId: string, version?: number) =>
      database.contextDomain.getContext({ identity, input: { projectId, version } })
    const update = (projectId: string, expectedVersion: number, nextPatch = patch) =>
      database.contextDomain.patchContext({
        identity,
        input: { projectId, expectedVersion, requestId: randomUUID(), patch: nextPatch }
      })

    it('creates durable version zero alongside a new standalone project', async () => {
      const project = await database.project()
      const first = ok(await get(project.id))
      expect(first).toMatchObject({
        version: 0,
        entries: [],
        actor: identity.subject,
        change: { kind: 'initial' }
      })
      expect(ok(await get(project.id))).toEqual(first)
      expect(
        (
          await database.pool.query(
            'SELECT * FROM project_assistant.context_sync_outbox WHERE project_id=$1',
            [project.id]
          )
        ).rows
      ).toHaveLength(0)
    })

    it('adds, replaces, removes and restores without changing historical versions', async () => {
      const project = await database.project()
      const first = ok(await update(project.id, 0))
      const entry = first.entries[0]
      if (!entry) throw new Error('Missing entry')
      const second = ok(
        await update(project.id, 1, [
          {
            kind: 'replace',
            entryId: entry.id,
            text: 'Desktop and web',
            source: { kind: 'manual' }
          }
        ])
      )
      expect(second.entries[0]?.id).toBe(entry.id)
      const third = ok(
        await update(project.id, 2, [
          { kind: 'remove', entryId: entry.id, source: { kind: 'manual' } }
        ])
      )
      expect(third.entries).toEqual([])
      const restored = ok(
        await database.contextDomain.restoreContext({
          identity,
          input: {
            projectId: project.id,
            expectedVersion: 3,
            fromVersion: 1,
            requestId: randomUUID()
          }
        })
      )
      expect(restored).toMatchObject({
        version: 4,
        entries: first.entries,
        change: { kind: 'restore', fromVersion: 1 }
      })
      expect(ok(await get(project.id, 1))).toEqual(first)
      expect(ok(await get(project.id, 2))).toEqual(second)
      expect(
        (
          await database.pool.query(
            'SELECT mode,generation FROM project_assistant.official_memory_workspaces WHERE project_id=$1',
            [project.id]
          )
        ).rows
      ).toEqual([])
      expect(
        (
          await database.pool.query(
            'SELECT id FROM project_assistant.context_sync_outbox WHERE project_id=$1',
            [project.id]
          )
        ).rows
      ).toEqual([])
    })

    it('deduplicates concurrent requests and rejects reused keys with changed input', async () => {
      const project = await database.project()
      const input = { projectId: project.id, expectedVersion: 0, requestId: randomUUID(), patch }
      const replies = await Promise.all(
        Array.from({ length: 6 }, () => database.contextDomain.patchContext({ identity, input }))
      )
      const first = ok(
        replies[0] ?? {
          kind: 'error',
          error: { code: 'service-unavailable', message: 'Missing', retryable: false }
        }
      )
      for (const reply of replies) expect(ok(reply)).toEqual(first)
      expect(first.version).toBe(1)
      expect(
        await database.contextDomain.patchContext({
          identity,
          input: { ...input, expectedVersion: 1 }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'idempotency-conflict' } })
      const outbox = await database.pool.query(
        'SELECT id FROM project_assistant.context_sync_outbox WHERE project_id=$1',
        [project.id]
      )
      expect(outbox.rows).toHaveLength(0)
    })

    it('returns 409 and the winning version for concurrent editors', async () => {
      const project = await database.project()
      const app = createContextRoutes({
        domain: database.contextDomain,
        authBoundary: async (c, next) => {
          c.set('identity', identity)
          await next()
        }
      })
      const results = await Promise.all(
        Array.from({ length: 2 }, () =>
          app.request(`${API_PREFIX}/operations/patchContext`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              projectId: project.id,
              expectedVersion: 0,
              requestId: randomUUID(),
              patch
            })
          })
        )
      )
      expect(results.map((result) => result.status).sort()).toEqual([200, 409])
      const conflict = results.find((response) => response.status === 409)
      expect(await conflict?.json()).toMatchObject({
        error: { code: 'version-conflict', currentVersion: 1 }
      })
    })

    it('rolls back context, pointer, memory generation and receipt when notification recording fails', async () => {
      const project = await database.project()
      const requestId = randomUUID()
      const domain = createContextDomain({
        pool: database.applicationPool,
        recordChange: async ({ client }) => {
          await client.query('SELECT 1')
          throw new Error('Injected record failure')
        }
      })
      expect(
        await domain.patchContext({
          identity,
          input: { projectId: project.id, expectedVersion: 0, requestId, patch }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'service-unavailable' } })
      expect(ok(await get(project.id)).version).toBe(0)
      expect(
        (
          await database.pool.query(
            'SELECT id FROM project_assistant.context_sync_outbox WHERE project_id=$1',
            [project.id]
          )
        ).rows
      ).toHaveLength(0)
      expect(
        (
          await database.pool.query(
            'SELECT request_id FROM project_assistant.operation_receipts WHERE request_id=$1',
            [requestId]
          )
        ).rows
      ).toHaveLength(0)
    })

    it('rejects other accounts and revoked receipt replay', async () => {
      const project = await database.project()
      expect(
        await database.contextDomain.getContext({
          identity: other,
          input: { projectId: project.id }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      const input = { projectId: project.id, expectedVersion: 0, requestId: randomUUID(), patch }
      ok(await database.contextDomain.patchContext({ identity, input }))
      await database.pool.query(
        "UPDATE project_assistant.project_members SET status='revoked' WHERE project_id=$1 AND subject=$2",
        [project.id, identity.subject]
      )
      expect(await database.contextDomain.patchContext({ identity, input })).toMatchObject({
        kind: 'error',
        error: { code: 'not-found' }
      })
    })

    it('validates message source ownership and rejects cross-project and assistant sources', async () => {
      const fixture = await database.turn()
      const accepted = ok(
        await update(fixture.project.id, 0, [
          {
            kind: 'add',
            category: 'background',
            text: 'From my message',
            source: { kind: 'message', messageId: fixture.message.id }
          }
        ])
      )
      expect(accepted.entries[0]?.source).toEqual({
        kind: 'message',
        messageId: fixture.message.id
      })
      const foreign = await database.project()
      expect(
        await update(foreign.id, 0, [
          {
            kind: 'add',
            category: 'background',
            text: 'Forged',
            source: { kind: 'message', messageId: fixture.message.id }
          }
        ])
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      const participant = (
        await database.pool.query(
          "SELECT id FROM project_assistant.conversation_participants WHERE conversation_id=$1 AND kind='assistant'",
          [fixture.conversation.id]
        )
      ).rows[0]
      const assistantId = randomUUID()
      await database.pool.query(
        'INSERT INTO project_assistant.messages(id,conversation_id,turn_id,participant_id,text,sequence) VALUES ($1,$2,$3,$4,$5,2)',
        [assistantId, fixture.conversation.id, fixture.turnId, participant.id, 'Suggested only']
      )
      expect(
        await update(
          fixture.project.id,
          1,
          OperationSchemas.patchContext.input.parse({
            projectId: fixture.project.id,
            expectedVersion: 1,
            requestId: randomUUID(),
            patch: [
              {
                kind: 'add',
                category: 'decision',
                text: 'Not adopted',
                source: { kind: 'message', messageId: assistantId }
              }
            ]
          }).patch
        )
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    })

    it('preserves private entries on other members’ edits and rechecks their sources for history and receipt replay', async () => {
      const { project, message } = await database.turn()
      await database.pool.query(
        "INSERT INTO project_assistant.project_members(project_id,subject,role,status) VALUES($1,$2,'member','active')",
        [project.id, other.subject]
      )
      const general = ok(
        await database.domain.listConversations({ identity, input: { projectId: project.id } })
      ).items.find((room) => room.title === 'General')
      if (!general) throw Error('General room missing')
      const input = OperationSchemas.patchContext.input.parse({
        projectId: project.id,
        expectedVersion: 0,
        requestId: randomUUID(),
        patch: [
          {
            kind: 'add',
            category: 'decision',
            text: 'private decision',
            source: { kind: 'message', messageId: message.id }
          }
        ]
      })
      const original = ok(await database.contextDomain.patchContext({ identity, input }))
      const secret = original.entries[0]
      if (!secret) throw Error('Private entry missing')
      const historical = await database.contextDomain.getContext({
        identity: other,
        input: { projectId: project.id, version: 1 }
      })
      expect(ok(historical)).toMatchObject({ entries: [], change: { kind: 'initial' } })
      const recall = (conversationId: typeof general.id, data: unknown) =>
        domainTransaction(database.applicationPool, (client) =>
          visibleTencentRecall({ client, identity, conversationId, projectId: project.id }, data)
        )
      const provider = {
        items: [
          { content: message.text, originalMetadata: 'private metadata' },
          { content: 'private decision' },
          { content: 'unverified summary' }
        ]
      }
      const privateRoomResult = await recall(message.conversationId, provider)
      expect(privateRoomResult.messages).toEqual([{ messageId: message.id, text: message.text }])
      expect(privateRoomResult.entries).toEqual([{ id: secret.id, text: 'private decision' }])
      expect(await recall(general.id, provider)).toEqual({ messages: [], entries: [] })
      const forGeneral = await domainTransaction(database.applicationPool, (client) =>
        getContextVersion({ client, identity, projectId: project.id, conversationId: general.id })
      )
      expect(forGeneral).toMatchObject({ entries: [], change: { kind: 'initial' } })
      expect(
        await database.contextDomain.patchContext({
          identity: other,
          input: {
            ...input,
            expectedVersion: 1,
            requestId: randomUUID(),
            patch: [{ kind: 'remove', entryId: secret.id, source: { kind: 'manual' } }]
          }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      const publicEdit = ok(
        await database.contextDomain.patchContext({
          identity: other,
          input: {
            ...input,
            expectedVersion: 1,
            requestId: randomUUID(),
            patch
          }
        })
      )
      expect(publicEdit.entries.map((e) => e.text)).toEqual(['Web only'])
      expect(ok(await get(project.id)).entries.map((e) => e.text)).toEqual([
        'private decision',
        'Web only'
      ])
      expect(
        await database.contextDomain.restoreContext({
          identity: other,
          input: {
            projectId: project.id,
            expectedVersion: 2,
            fromVersion: 0,
            requestId: randomUUID()
          }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      await database.pool.query(
        'INSERT INTO project_assistant.withdrawn_messages(message_id) VALUES($1)',
        [message.id]
      )
      expect(await recall(message.conversationId, provider)).toEqual({ messages: [], entries: [] })
      const replay = ok(await database.contextDomain.patchContext({ identity, input }))
      expect(replay).toMatchObject({ version: 1, entries: [], change: { kind: 'initial' } })
    })

    it('rejects missing entries and archived writes', async () => {
      const project = await database.project()
      const input = OperationSchemas.patchContext.input.parse({
        projectId: project.id,
        expectedVersion: 0,
        requestId: randomUUID(),
        patch: [{ kind: 'remove', entryId: randomUUID(), source: { kind: 'manual' } }]
      })
      expect(await database.contextDomain.patchContext({ identity, input })).toMatchObject({
        kind: 'error',
        error: { code: 'invalid-input' }
      })
      await database.pool.query(
        "UPDATE project_assistant.projects SET status='archived' WHERE id=$1",
        [project.id]
      )
      expect(await update(project.id, 0)).toMatchObject({
        kind: 'error',
        error: { code: 'project-archived' }
      })
      expect(ok(await get(project.id)).version).toBe(0)
    })

    it('protects committed history against update and delete even by the migration owner', async () => {
      const project = await database.project()
      await expect(
        database.pool.query(
          "UPDATE project_assistant.context_versions SET payload=jsonb_set(payload,'{entries}','[]') WHERE project_id=$1",
          [project.id]
        )
      ).rejects.toMatchObject({ code: '23514' })
      await expect(
        database.pool.query('DELETE FROM project_assistant.context_versions WHERE project_id=$1', [
          project.id
        ])
      ).rejects.toMatchObject({ code: '23514' })
    })
  }
)
