import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Identity, MemoryRecall, ProjectId } from '@orca-cloud/project-assistant-contract'
import { SnapshotIdSchema } from '@orca-cloud/project-assistant-contract'
import {
  contextIdentity as owner,
  otherContextIdentity as member,
  contextOk as ok
} from '../../test-support/project-context-database.js'
import { createMemoryDatabase } from '../../test-support/project-memory-database.js'
import { createMemoryRecall, verifyMemoryRecords } from './memory-recall.js'
import { createContextSnapshotPort } from '../project-context/context-snapshot.js'
import { persistContextSnapshot } from '../project-context/context-snapshot-store.js'
import { CONTEXT_TEMPLATE_VERSION } from '../project-context/snapshot-input.js'
import { createGenerationDomain } from '../generation/generation-domain.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { requireProject } from '../project-domain/project-access.js'

const signal = () => new AbortController().signal

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)('shared workspace memory', () => {
  let db: Awaited<ReturnType<typeof createMemoryDatabase>>
  beforeAll(async () => {
    db = await createMemoryDatabase()
  })
  afterAll(async () => {
    await db?.close()
  })
  const sync = (projectId: ProjectId) =>
    db.sync.syncProject({ identity: owner, projectId, signal: signal() }).then(ok)
  const query = (projectId: ProjectId, identity: Identity = member) =>
    db.recall.query({ identity, projectId, text: 'Web only', limit: 20, signal: signal() }).then(ok)
  const join = (projectId: ProjectId) =>
    db.pool.query(
      "INSERT INTO project_assistant.project_members(project_id,subject,role) VALUES ($1,$2,'member')",
      [projectId, member.subject]
    )
  const revoke = (projectId: ProjectId) =>
    db.pool.query(
      "UPDATE project_assistant.project_members SET status='revoked' WHERE project_id=$1 AND subject=$2",
      [projectId, member.subject]
    )

  it('shares bound confirmed context while preserving the original user namespace and remote IDs', async () => {
    const project = await db.project()
    await join(project.id)
    await db.update(project.id, 0)
    await sync(project.id)
    const original = await query(project.id, owner)
    const shared = await query(project.id)
    expect(shared).toEqual(original)
    expect(shared).toMatchObject({
      kind: 'available',
      records: [{ sources: [{ subject: owner.subject }] }]
    })
    const seen: string[] = []
    const recall = createMemoryRecall({
      pool: db.applicationPool,
      memory: {
        async read(input) {
          seen.push(input.scope.subject)
          return db.memory.read(input)
        }
      }
    })
    expect(
      ok(
        await recall.query({
          identity: member,
          projectId: project.id,
          text: 'Web only',
          limit: 20,
          signal: signal()
        })
      )
    ).toEqual(original)
    expect(seen).toEqual([owner.subject])
    const foreign = await db.project()
    await join(foreign.id)
    const wrong = createMemoryRecall({
      pool: db.applicationPool,
      memory: {
        async read() {
          return original
        }
      }
    })
    expect(
      ok(
        await wrong.query({
          identity: member,
          projectId: foreign.id,
          text: 'Web only',
          limit: 20,
          signal: signal()
        })
      )
    ).toEqual({ kind: 'degraded', reason: 'invalid-source', records: [] })
  })

  it('excludes message sources in private rooms, then rechecks participation after remote I/O', async () => {
    const fixture = await db.turn()
    await join(fixture.project.id)
    await db.update(fixture.project.id, 0, [
      {
        kind: 'add',
        category: 'background',
        text: 'Web only',
        source: { kind: 'message', messageId: fixture.message.id }
      }
    ])
    await sync(fixture.project.id)
    expect(await query(fixture.project.id)).toEqual({
      kind: 'available',
      mode: 'keyword',
      records: []
    })
    await db.pool.query(
      "INSERT INTO project_assistant.conversation_participants(id,conversation_id,project_id,kind,subject) VALUES ($1,$2,$3,'user',$4)",
      [randomUUID(), fixture.conversation.id, fixture.project.id, member.subject]
    )
    expect(await query(fixture.project.id)).toMatchObject({
      kind: 'available',
      records: [{ text: 'Web only' }]
    })
    const delayed = createMemoryRecall({
      pool: db.applicationPool,
      memory: {
        async read(input) {
          const result = await db.memory.read(input)
          await db.pool.query(
            'DELETE FROM project_assistant.conversation_participants WHERE conversation_id=$1 AND subject=$2',
            [fixture.conversation.id, member.subject]
          )
          return result
        }
      }
    })
    expect(
      ok(
        await delayed.query({
          identity: member,
          projectId: fixture.project.id,
          text: 'Web only',
          limit: 20,
          signal: signal()
        })
      )
    ).toEqual({ kind: 'available', mode: 'keyword', records: [] })
  })

  it('retains verified shared background after its author leaves without granting the author access', async () => {
    const fixture = await db.turn()
    const projectId = fixture.project.id
    await join(projectId)
    await db.update(projectId, 0, [
      {
        kind: 'add',
        category: 'background',
        text: 'Web only shared fact',
        source: { kind: 'manual' }
      },
      {
        kind: 'add',
        category: 'constraint',
        text: 'Web only private source',
        source: { kind: 'message', messageId: fixture.message.id }
      }
    ])
    await sync(projectId)
    const before = await query(projectId)
    expect(before).toMatchObject({ kind: 'available', records: [{ text: 'Web only shared fact' }] })
    await db.pool.query(
      "UPDATE project_assistant.project_members SET status='revoked' WHERE project_id=$1 AND subject=$2",
      [projectId, owner.subject]
    )
    expect(await query(projectId)).toEqual(before)
    if (before.kind !== 'available') throw new Error('Missing shared background')
    expect(
      await domainTransaction(db.applicationPool, (client) =>
        verifyMemoryRecords({
          client,
          identity: member,
          projectId,
          records: before.records,
          version: 1
        })
      )
    ).toBe(true)
    expect(
      await db.recall.query({
        identity: owner,
        projectId,
        text: 'Web only',
        limit: 20,
        signal: signal()
      })
    ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    expect(
      await db.contextDomain.patchContext({
        identity: owner,
        input: {
          projectId,
          expectedVersion: 1,
          requestId: randomUUID(),
          patch: [
            {
              kind: 'add',
              category: 'background',
              text: 'Unauthorized injection',
              source: { kind: 'manual' }
            }
          ]
        }
      })
    ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    expect(
      await db.sync.syncProject({ identity: owner, projectId, signal: signal() })
    ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    await revoke(projectId)
    expect(
      await db.recall.query({
        identity: member,
        projectId,
        text: 'Web only',
        limit: 20,
        signal: signal()
      })
    ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
  })

  it('rejects revoked readers after remote search, including a still valid identity', async () => {
    const project = await db.project()
    await join(project.id)
    await db.update(project.id, 0)
    await sync(project.id)
    const delayed = createMemoryRecall({
      pool: db.applicationPool,
      memory: {
        async read(input) {
          const result = await db.memory.read(input)
          await revoke(project.id)
          return result
        }
      }
    })
    expect(
      await delayed.query({
        identity: member,
        projectId: project.id,
        text: 'Web only',
        limit: 20,
        signal: signal()
      })
    ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    expect(
      await db.recall.query({
        identity: member,
        projectId: project.id,
        text: 'Web only',
        limit: 20,
        signal: signal()
      })
    ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
  })

  it('shares completed discussion only with participants in its original room', async () => {
    const fixture = await db.turn()
    const generation = createGenerationDomain({
      pool: db.applicationPool,
      hooks: {
        persistSnapshot: async ({ client, snapshot }) => {
          await persistContextSnapshot({ client, identity: owner, snapshot })
        }
      }
    })
    const claim = ok(
      await generation.claim({
        identity: owner,
        turnId: fixture.turnId,
        workerId: 'shared-discussion',
        leaseMs: 60_000
      })
    )
    const snapshot = await db.snapshot(fixture)
    ok(await generation.commit({ claim, change: { kind: 'snapshot', snapshot } }))
    ok(
      await generation.commit({
        claim,
        change: {
          kind: 'checkpoint',
          event: {
            kind: 'checkpoint',
            text: 'Web only discussion',
            state: { kind: 'streaming', snapshotId: snapshot.id, checkpoint: 0 }
          }
        }
      })
    )
    ok(
      await generation.commit({
        claim,
        change: {
          kind: 'complete',
          text: 'Web only discussion',
          usage: { inputTokens: 10, outputTokens: 10 },
          plan: null
        }
      })
    )
    await join(fixture.project.id)
    await sync(fixture.project.id)
    expect(await query(fixture.project.id)).toEqual({
      kind: 'available',
      mode: 'keyword',
      records: []
    })
    await db.pool.query(
      "INSERT INTO project_assistant.conversation_participants(id,conversation_id,project_id,kind,subject) VALUES ($1,$2,$3,'user',$4)",
      [randomUUID(), fixture.conversation.id, fixture.project.id, member.subject]
    )
    const memory = await query(fixture.project.id)
    expect(memory).toMatchObject({
      kind: 'available',
      records: [
        { text: 'Web only discussion', sources: [{ subject: owner.subject, kind: 'discussion' }] }
      ]
    })
    if (memory.kind !== 'available') throw new Error('Missing shared discussion')
    expect(
      await domainTransaction(db.applicationPool, (client) =>
        verifyMemoryRecords({
          client,
          identity: member,
          projectId: fixture.project.id,
          records: memory.records,
          version: 0
        })
      )
    ).toBe(true)
    await revoke(fixture.project.id)
    await expect(
      domainTransaction(db.applicationPool, (client) =>
        verifyMemoryRecords({
          client,
          identity: member,
          projectId: fixture.project.id,
          records: memory.records,
          version: 0
        })
      )
    ).rejects.toMatchObject({ detail: { code: 'not-found' } })
  })

  it('verifies shared source bindings at assembly and final snapshot commit, rejecting forged ports', async () => {
    const project = await db.project()
    await join(project.id)
    const context = await db.update(project.id, 0)
    await sync(project.id)
    const memory = await query(project.id)
    const conversation = ok(
      await db.domain.createConversation({
        identity: member,
        input: { projectId: project.id, title: 'Member room', requestId: randomUUID() }
      })
    )
    const turn = ok(
      await createGenerationDomain({ pool: db.applicationPool }).submitTurn({
        identity: member,
        input: {
          conversationId: conversation.id,
          requestId: randomUUID(),
          text: 'What is the scope?',
          mode: { kind: 'chat' }
        }
      })
    )
    const currentMessage = ok(
      await db.domain.listMessages({ identity: member, input: { conversationId: conversation.id } })
    ).items[0]
    if (!currentMessage) throw new Error('Missing member message')
    const assembler = createContextSnapshotPort({
      model: {
        async countTokens() {
          return { kind: 'ok', value: { tokens: 20, counterVersion: 'shared-test' } }
        }
      },
      readProject: (input) =>
        domainTransaction(db.applicationPool, (client) => requireProject({ ...input, client })),
      readCompletedTurns: async () => [],
      verifyMemoryRecords: (input) =>
        domainTransaction(db.applicationPool, (client) => verifyMemoryRecords({ ...input, client }))
    })
    const request = {
      identity: member,
      projectId: project.id,
      attemptId: turn.attempt.id,
      context,
      memory,
      currentMessage,
      history: [],
      plan: null,
      model: 'fixture',
      templateVersion: CONTEXT_TEMPLATE_VERSION,
      budget: { inputTokens: 1000, contextTokens: 500, outputTokens: 100 },
      signal: signal()
    }
    const snapshot = ok(await assembler.assemble(request))
    expect(snapshot.memory).toEqual(memory)
    await domainTransaction(db.applicationPool, (client) =>
      persistContextSnapshot({ client, identity: member, snapshot })
    )
    if (memory.kind !== 'available') throw new Error('Missing shared memory')
    const forged: MemoryRecall = {
      ...memory,
      records: memory.records.map((record) => ({ ...record, recordId: 'unbound-forged' }))
    }
    expect(ok(await assembler.assemble({ ...request, memory: forged })).memory).toEqual({
      kind: 'degraded',
      reason: 'invalid-source',
      records: []
    })
    await expect(
      domainTransaction(db.applicationPool, (client) =>
        persistContextSnapshot({
          client,
          identity: member,
          snapshot: { ...snapshot, id: SnapshotIdSchema.parse(randomUUID()), memory: forged }
        })
      )
    ).rejects.toMatchObject({ detail: { code: 'invalid-input' } })
    await revoke(project.id)
    await expect(
      domainTransaction(db.applicationPool, (client) =>
        persistContextSnapshot({ client, identity: member, snapshot })
      )
    ).rejects.toMatchObject({ detail: { code: 'not-found' } })
  })
})
