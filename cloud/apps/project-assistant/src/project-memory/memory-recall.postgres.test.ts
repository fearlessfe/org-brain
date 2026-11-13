import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  EntryIdSchema,
  type ProjectId,
  type MemoryRecall
} from '@orca-cloud/project-assistant-contract'
import {
  contextIdentity as identity,
  contextOk as ok,
  otherContextIdentity as other
} from '../../test-support/project-context-database.js'
import { createMemoryDatabase } from '../../test-support/project-memory-database.js'
import { createMemoryRecall } from './memory-recall.js'
import { createMemoryCoreClient } from './memory-core-client.js'
import { createMemorySync } from './memory-sync.js'
import { createContextSnapshotPort } from '../project-context/context-snapshot.js'
import { CONTEXT_TEMPLATE_VERSION } from '../project-context/snapshot-input.js'
import { createGenerationDomain } from '../generation/generation-domain.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { requireProject } from '../project-domain/project-access.js'

const signal = () => new AbortController().signal

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'P07 PostgreSQL recall and input boundary',
  () => {
    let db: Awaited<ReturnType<typeof createMemoryDatabase>>
    beforeAll(async () => {
      db = await createMemoryDatabase()
    })
    afterAll(async () => {
      await db?.close()
    })
    const sync = (projectId: ProjectId) =>
      db.sync.syncProject({ identity, projectId, signal: signal() }).then(ok)
    const query = (projectId: string, text = 'Web only') =>
      db.recall.query({ identity, projectId, text, limit: 10, signal: signal() }).then(ok)

    it('recalls message-sourced confirmed background into a new conversation input', async () => {
      const first = await db.turn()
      const context = await db.update(first.project.id, 0, [
        {
          kind: 'add',
          category: 'constraint',
          text: 'Web only',
          source: { kind: 'message', messageId: first.message.id }
        }
      ])
      await sync(first.project.id)
      const conversation = ok(
        await db.domain.createConversation({
          identity,
          input: {
            projectId: first.project.id,
            title: 'New conversation',
            requestId: randomUUID()
          }
        })
      )
      const generation = createGenerationDomain({ pool: db.applicationPool })
      const turn = ok(
        await generation.submitTurn({
          identity,
          input: {
            conversationId: conversation.id,
            requestId: randomUUID(),
            text: 'What platform?',
            mode: { kind: 'chat' }
          }
        })
      )
      const currentMessage = ok(
        await db.domain.listMessages({
          identity,
          input: { conversationId: conversation.id, limit: 100 }
        })
      ).items[0]
      if (!currentMessage) throw new Error('Missing new message')
      const memory = await query(first.project.id)
      expect(memory).toMatchObject({
        kind: 'available',
        mode: 'keyword',
        records: [
          {
            text: 'Web only',
            sources: [{ source: { kind: 'message', messageId: first.message.id } }]
          }
        ]
      })
      const assembler = createContextSnapshotPort({
        model: {
          async countTokens() {
            return { kind: 'ok', value: { tokens: 10, counterVersion: 'p07-fixture' } }
          }
        },
        readProject: (input) =>
          domainTransaction(db.applicationPool, (client) => requireProject({ ...input, client })),
        readCompletedTurns: async () => []
      })
      const snapshot = ok(
        await assembler.assemble({
          identity,
          projectId: first.project.id,
          attemptId: turn.attempt.id,
          context,
          memory,
          history: [],
          currentMessage,
          plan: null,
          model: 'glm-5.3',
          templateVersion: CONTEXT_TEMPLATE_VERSION,
          budget: { inputTokens: 1000, contextTokens: 500, outputTokens: 100 },
          signal: signal()
        })
      )
      expect(snapshot.memory).toEqual(memory)
      expect(snapshot.input.messages[0]?.content).toContain('Web only')
      expect(snapshot.input.messages[0]?.content).toContain(first.message.id)
      expect(snapshot.currentMessage.conversationId).not.toBe(first.conversation.id)
    })

    it('filters deleted or corrected facts immediately without waiting for remote cleanup', async () => {
      const project = await db.project()
      const first = await db.update(project.id, 0)
      await sync(project.id)
      const previous = await query(project.id)
      const entry = first.entries[0]
      if (!entry || previous.kind !== 'available') throw new Error('Missing fixture')
      await db.update(project.id, 1, [
        { kind: 'remove', entryId: entry.id, source: { kind: 'manual' } }
      ])
      expect(await query(project.id)).toEqual({
        kind: 'degraded',
        reason: 'invalid-source',
        records: []
      })
      await sync(project.id)
      expect(await query(project.id)).toEqual({ kind: 'available', mode: 'keyword', records: [] })
      const stale = createMemoryRecall({
        pool: db.applicationPool,
        memory: {
          async read() {
            return previous
          }
        }
      })
      expect(
        ok(
          await stale.query({
            identity,
            projectId: project.id,
            text: 'Web only',
            limit: 10,
            signal: signal()
          })
        )
      ).toEqual({ kind: 'degraded', reason: 'invalid-source', records: [] })
    })

    it('rejects edited bodies and unknown or mixed-source summaries as a whole', async () => {
      const project = await db.project()
      await db.update(project.id, 0)
      await sync(project.id)
      const original = await query(project.id)
      if (original.kind !== 'available' || !original.records[0]) throw new Error('Missing fixture')
      const record = original.records[0]
      const source = record.sources[0]
      if (!source) throw new Error('Missing source')
      const variants: MemoryRecall[] = [
        { ...original, records: [{ ...record, text: 'Tampered body' }] },
        { ...original, records: [{ ...record, recordId: 'unbound-summary' }] },
        {
          ...original,
          records: [
            {
              ...record,
              sources: [
                ...record.sources,
                { ...source, entryId: EntryIdSchema.parse(randomUUID()) }
              ]
            }
          ]
        }
      ]
      for (const result of variants) {
        const recall = createMemoryRecall({
          pool: db.applicationPool,
          memory: {
            async read() {
              return result
            }
          }
        })
        expect(
          ok(
            await recall.query({
              identity,
              projectId: project.id,
              text: 'Web only',
              limit: 10,
              signal: signal()
            })
          )
        ).toEqual({ kind: 'degraded', reason: 'invalid-source', records: [] })
      }
    })

    it('blocks foreign projects and accounts even when upstream returns otherwise valid records', async () => {
      const project = await db.project()
      const foreign = await db.project()
      await db.update(project.id, 0)
      await db.update(foreign.id, 0)
      await sync(project.id)
      await sync(foreign.id)
      const records = await query(project.id)
      const faulty = createMemoryRecall({
        pool: db.applicationPool,
        memory: {
          async read() {
            return records
          }
        }
      })
      expect(
        ok(
          await faulty.query({
            identity,
            projectId: foreign.id,
            text: 'Web only',
            limit: 10,
            signal: signal()
          })
        )
      ).toEqual({ kind: 'degraded', reason: 'invalid-source', records: [] })
      expect(
        await db.recall.query({
          identity: other,
          projectId: project.id,
          text: 'Web only',
          limit: 10,
          signal: signal()
        })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    })

    it('rechecks the current version after a delayed recall', async () => {
      const project = await db.project()
      const first = await db.update(project.id, 0)
      await sync(project.id)
      const entry = first.entries[0]
      if (!entry) throw new Error('Missing entry')
      const delayed = createMemoryRecall({
        pool: db.applicationPool,
        memory: {
          async read(input) {
            const result = await db.memory.read(input)
            await db.update(project.id, 1, [
              {
                kind: 'replace',
                entryId: entry.id,
                text: 'Desktop only',
                source: { kind: 'manual' }
              }
            ])
            return result
          }
        }
      })
      expect(
        ok(
          await delayed.query({
            identity,
            projectId: project.id,
            text: 'Web only',
            limit: 10,
            signal: signal()
          })
        )
      ).toEqual({ kind: 'degraded', reason: 'unverified', records: [] })
    })

    it('rechecks authorization after upstream access', async () => {
      const fixture = await db.turn()
      await db.update(fixture.project.id, 0, [
        {
          kind: 'add',
          category: 'background',
          text: 'Web only',
          source: { kind: 'message', messageId: fixture.message.id }
        }
      ])
      await sync(fixture.project.id)
      const revoked = createMemoryRecall({
        pool: db.applicationPool,
        memory: {
          async read(input) {
            const result = await db.memory.read(input)
            await db.pool.query(
              "UPDATE project_assistant.project_members SET status='revoked' WHERE project_id=$1",
              [fixture.project.id]
            )
            return result
          }
        }
      })
      expect(
        await revoked.query({
          identity,
          projectId: fixture.project.id,
          text: 'Web only',
          limit: 10,
          signal: signal()
        })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    })

    it('preserves unsupported semantic recall and reports offline queries as degraded', async () => {
      const project = await db.project()
      await db.update(project.id, 0)
      await sync(project.id)
      const semantic = createMemoryCoreClient({
        url: db.server.url,
        apiKey: 'fixture-key',
        serviceId: 'p07-test'
      })
      const recall = createMemoryRecall({ pool: db.applicationPool, memory: semantic })
      expect(
        ok(
          await recall.query({
            identity,
            projectId: project.id,
            text: 'Web only',
            limit: 10,
            signal: signal()
          })
        )
      ).toEqual({ kind: 'degraded', reason: 'unsupported', records: [] })
      db.server.failNext({
        path: '/v3/conversation/search',
        kind: 'response',
        status: 503,
        body: {}
      })
      expect(await query(project.id)).toEqual({
        kind: 'degraded',
        reason: 'unavailable',
        records: []
      })
    })

    it('does not mark an oversized memory write as synchronized or discard saved context', async () => {
      const project = await db.project()
      const context = await db.update(project.id, 0, [
        { kind: 'add', category: 'background', text: 'x'.repeat(9000), source: { kind: 'manual' } }
      ])
      const current = createMemorySync({
        fitsWrite: db.memory.fitsWrite,
        pool: db.applicationPool,
        memory: db.memory
      })
      expect(
        ok(await current.syncProject({ identity, projectId: project.id, signal: signal() }))
      ).toMatchObject({ status: { kind: 'degraded', reason: 'unsupported' } })
      expect(
        ok(await db.contextDomain.getContext({ identity, input: { projectId: project.id } }))
      ).toEqual(context)
    })
  }
)
