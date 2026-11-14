import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  SnapshotSchema,
  MEMORY_SOURCES_HEADER,
  DISCUSSION_MEMORY_CAPABILITY,
  isWorkspaceAgentConversation,
  type MemoryRecall,
  type ProjectId
} from '@orca-cloud/project-assistant-contract'
import { createMemoryDatabase } from '../../test-support/project-memory-database.js'
import {
  contextIdentity as identity,
  contextOk as ok,
  otherContextIdentity as stranger
} from '../../test-support/project-context-database.js'
import { createGenerationDomain } from '../generation/generation-domain.js'
import { persistContextSnapshot } from '../project-context/context-snapshot-store.js'
import { createContextSnapshotPort } from '../project-context/context-snapshot.js'
import { CONTEXT_TEMPLATE_VERSION } from '../project-context/snapshot-input.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { requireProject } from '../project-domain/project-access.js'
import { verifyDiscussionRecords } from './discussion-sources.js'
import { createMemorySyncWorker } from './memory-sync-worker.js'
import { createMemoryRecall, verifyMemoryRecords } from './memory-recall.js'
import { createContextRoutes } from '../http/context-routes.js'

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'discussion memory provenance',
  () => {
    let db: Awaited<ReturnType<typeof createMemoryDatabase>>
    beforeAll(async () => {
      db = await createMemoryDatabase()
    })
    afterAll(async () => {
      await db?.close()
    })
    const signal = () => new AbortController().signal
    const sync = (projectId: ProjectId) =>
      db.sync.syncProject({ identity, projectId, signal: signal() }).then(ok)
    const query = (projectId: ProjectId) =>
      db.recall
        .query({ identity, projectId, text: 'current question', limit: 20, signal: signal() })
        .then(ok)
    const generation = () =>
      createGenerationDomain({
        pool: db.applicationPool,
        hooks: {
          persistSnapshot: async ({ client, snapshot }) => {
            await persistContextSnapshot({ client, identity, snapshot })
          }
        }
      })
    async function begin() {
      const fixture = await db.turn()
      const domain = generation()
      const claim = ok(
        await domain.claim({
          identity,
          turnId: fixture.turnId,
          workerId: 'discussion-test',
          leaseMs: 60_000
        })
      )
      const snapshot = await db.snapshot(fixture)
      ok(await domain.commit({ claim, change: { kind: 'snapshot', snapshot } }))
      return { fixture, domain, claim, snapshot }
    }
    async function complete(
      input: Awaited<ReturnType<typeof begin>>,
      text = 'A possible approach, not an accepted decision.'
    ) {
      ok(
        await input.domain.commit({
          claim: input.claim,
          change: {
            kind: 'checkpoint',
            event: {
              kind: 'checkpoint',
              text,
              state: { kind: 'streaming', snapshotId: input.snapshot.id, checkpoint: 0 }
            }
          }
        })
      )
      return input.domain.commit({
        claim: input.claim,
        change: {
          kind: 'complete',
          text,
          usage: { inputTokens: 10, outputTokens: 10 },
          plan: null
        }
      })
    }

    it('discovers completed discussion at context v0 and supplies sourced quotations to a different conversation', async () => {
      const first = await begin()
      ok(await complete(first))
      const projectId = first.fixture.project.id
      expect(ok(await db.sync.status({ identity, projectId })).kind).toBe('pending')
      const worker = createMemorySyncWorker({
        pool: db.applicationPool,
        sync: db.sync,
        issuer: identity.issuer
      })
      expect(
        ok(await worker.runOnce(signal())).some(
          (report) => report.projectId === projectId && report.result.kind === 'ok'
        )
      ).toBe(true)
      const memory = await query(projectId)
      expect(memory).toMatchObject({
        kind: 'available',
        records: [
          {
            text: first.fixture.message.text,
            sources: [
              {
                kind: 'discussion',
                messageId: first.fixture.message.id,
                contextVersion: 0,
                author: { kind: 'user' }
              }
            ]
          }
        ]
      })
      const agentMemory = ok(
        await db.recall.query({
          identity,
          projectId,
          text: 'possible approach',
          limit: 20,
          signal: signal()
        })
      )
      expect(agentMemory).toMatchObject({
        kind: 'available',
        records: [
          {
            sources: [
              {
                kind: 'discussion',
                author: {
                  kind: 'assistant',
                  assistantId: `project-assistant:room:${first.fixture.conversation.id}`
                }
              }
            ]
          }
        ]
      })
      const context = ok(await db.contextDomain.getContext({ identity, input: { projectId } }))
      expect(context.entries).toEqual([])
      const conversation = ok(
        await db.domain.listConversations({ identity, input: { projectId } })
      ).items.find(isWorkspaceAgentConversation)
      if (!conversation) throw new Error('Missing workspace agent')
      const turn = ok(
        await generation().submitTurn({
          identity,
          input: {
            conversationId: conversation.id,
            requestId: randomUUID(),
            text: 'What did we discuss?',
            mode: { kind: 'chat' }
          }
        })
      )
      const messages = ok(
        await db.domain.listMessages({ identity, input: { conversationId: conversation.id } })
      )
      const currentMessage = messages.items[0]
      if (!currentMessage) throw new Error('Missing current message')
      const assembler = createContextSnapshotPort({
        conversation,
        model: {
          async countTokens() {
            return { kind: 'ok', value: { tokens: 20, counterVersion: 'discussion-fixture' } }
          }
        },
        readProject: (input) =>
          domainTransaction(db.applicationPool, (client) => requireProject({ ...input, client })),
        readCompletedTurns: async () => [],
        verifyMemoryRecords: (input) =>
          domainTransaction(db.applicationPool, (client) =>
            verifyMemoryRecords({ ...input, client })
          )
      })
      const snapshot = ok(
        await assembler.assemble({
          identity,
          projectId,
          attemptId: turn.attempt.id,
          context,
          memory,
          history: [],
          currentMessage,
          plan: null,
          model: 'fixture',
          templateVersion: CONTEXT_TEMPLATE_VERSION,
          budget: { inputTokens: 1000, contextTokens: 500, outputTokens: 100 },
          signal: signal()
        })
      )
      expect(snapshot.memory).toEqual(memory)
      expect(snapshot.input.messages[0]?.content).toContain(first.fixture.message.id)
      expect(snapshot.input.system).toContain('unconfirmed historical quotations')
      expect(snapshot.input.system).toContain('cloud context agent')
      expect(snapshot.currentMessage.conversationId).not.toBe(first.fixture.conversation.id)
      expect(snapshot.context.entries).toEqual([])
      await domainTransaction(db.applicationPool, (client) =>
        persistContextSnapshot({ client, identity, snapshot })
      )
      const routes = createContextRoutes({
        domain: db.contextDomain,
        authBoundary: async (c, next) => {
          c.set('identity', identity)
          await next()
        }
      })
      for (const supported of [false, true]) {
        const response = await routes.request('/v1/project-assistant/operations/getSnapshot', {
          method: 'POST',
          body: JSON.stringify({ snapshotId: snapshot.id }),
          headers: {
            'Content-Type': 'application/json',
            ...(supported ? { [MEMORY_SOURCES_HEADER]: DISCUSSION_MEMORY_CAPABILITY } : {})
          }
        })
        expect(response.status).toBe(200)
        const shown = SnapshotSchema.parse(await response.json())
        expect(shown.memory).toEqual(
          supported ? memory : { kind: 'degraded', reason: 'unsupported', records: [] }
        )
        expect(shown.input).toEqual(snapshot.input)
        expect(shown.inputFingerprint).toBe(snapshot.inputFingerprint)
      }
      const agentDomain = generation()
      const agentClaim = ok(
        await agentDomain.claim({
          identity,
          turnId: turn.id,
          workerId: 'workspace-agent-test',
          leaseMs: 60_000
        })
      )
      ok(await agentDomain.commit({ claim: agentClaim, change: { kind: 'snapshot', snapshot } }))
      ok(
        await complete(
          {
            fixture: {
              ...first.fixture,
              conversation,
              turnId: turn.id,
              attemptId: turn.attempt.id,
              message: currentMessage
            },
            domain: agentDomain,
            claim: agentClaim,
            snapshot
          },
          'Workspace context suggestion, still unconfirmed.'
        )
      )
      await sync(projectId)
      const agentReply = ok(
        await db.recall.query({
          identity,
          projectId,
          text: 'Workspace context suggestion',
          limit: 20,
          signal: signal()
        })
      )
      expect(agentReply).toMatchObject({
        kind: 'available',
        records: [
          {
            sources: [
              {
                kind: 'discussion',
                conversationId: conversation.id,
                author: {
                  kind: 'assistant',
                  assistantId: `project-assistant:workspace-agent:${projectId}`
                }
              }
            ]
          }
        ]
      })
      expect(
        ok(await db.contextDomain.getContext({ identity, input: { projectId } })).entries
      ).toEqual([])
    })

    it('excludes streaming, interrupted and late old-version completions', async () => {
      const interrupted = await begin()
      await sync(interrupted.fixture.project.id)
      expect(await query(interrupted.fixture.project.id)).toMatchObject({
        kind: 'available',
        records: []
      })
      ok(await interrupted.domain.interrupt({ claim: interrupted.claim }))
      await sync(interrupted.fixture.project.id)
      expect(await query(interrupted.fixture.project.id)).toMatchObject({
        kind: 'available',
        records: []
      })
      const late = await begin()
      await db.update(late.fixture.project.id, 0)
      expect(await complete(late)).toMatchObject({
        kind: 'error',
        error: { code: 'version-conflict' }
      })
      await sync(late.fixture.project.id)
      expect(await query(late.fixture.project.id)).toMatchObject({ kind: 'available', records: [] })
    })

    it('invalidates discussion immediately on a context edit and never resurrects it on restore', async () => {
      const first = await begin()
      ok(await complete(first))
      const projectId = first.fixture.project.id
      await sync(projectId)
      const previous = await query(projectId)
      const saved = await db.update(projectId, 0)
      expect(await query(projectId)).toMatchObject({ kind: 'degraded', records: [] })
      await sync(projectId)
      expect(await query(projectId)).toMatchObject({ kind: 'available', records: [] })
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
            projectId,
            text: 'old discussion',
            limit: 10,
            signal: signal()
          })
        )
      ).toMatchObject({ kind: 'degraded', reason: 'invalid-source', records: [] })
      ok(
        await db.contextDomain.restoreContext({
          identity,
          input: {
            projectId,
            expectedVersion: saved.version,
            fromVersion: 0,
            requestId: randomUUID()
          }
        })
      )
      await sync(projectId)
      expect(await query(projectId)).toMatchObject({ kind: 'available', records: [] })
    })

    it('reconciles a lost discussion write response without repeating the accepted write', async () => {
      const first = await begin()
      ok(await complete(first))
      const projectId = first.fixture.project.id
      const before = db.server.calls.filter((call) => call.path.endsWith('/add')).length
      db.server.failNext({ path: '/v3/conversation/add', kind: 'disconnect' })
      expect(await sync(projectId)).toMatchObject({ status: { kind: 'degraded' } })
      expect(await sync(projectId)).toMatchObject({ status: { kind: 'synced' } })
      expect(db.server.calls.filter((call) => call.path.endsWith('/add')).length - before).toBe(2)
      expect(await query(projectId)).toMatchObject({
        kind: 'available',
        records: [{ text: first.fixture.message.text }]
      })
    })

    it('rejects forged quotations, attribution and foreign readers', async () => {
      const first = await begin()
      ok(await complete(first))
      const projectId = first.fixture.project.id
      await sync(projectId)
      const memory = await query(projectId)
      if (memory.kind !== 'available' || !memory.records[0])
        throw new Error('Missing recalled quotation')
      const record = memory.records[0]
      const source = record.sources[0]
      if (!source || !('kind' in source)) throw new Error('Missing discussion source')
      for (const altered of [
        { ...record, text: 'Fabricated statement' },
        {
          ...record,
          sources: [{ ...source, author: { kind: 'user' as const, subject: stranger.subject } }]
        },
        { ...record, sources: [{ ...source, start: 1 }] }
      ]) {
        expect(
          await domainTransaction(db.applicationPool, (client) =>
            verifyDiscussionRecords({ client, identity, projectId, version: 0, records: [altered] })
          )
        ).toBe(false)
      }
      expect(
        await db.recall.query({
          identity: stranger,
          projectId,
          text: 'current question',
          limit: 20,
          signal: signal()
        })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      const forged: MemoryRecall = {
        ...memory,
        records: [{ ...record, sources: [{ ...source, end: source.end - 1 }] }]
      }
      const recall = createMemoryRecall({
        pool: db.applicationPool,
        memory: {
          async read() {
            return forged
          }
        }
      })
      expect(
        ok(await recall.query({ identity, projectId, text: 'query', limit: 10, signal: signal() }))
      ).toMatchObject({ kind: 'degraded', reason: 'invalid-source', records: [] })
    })
  }
)
