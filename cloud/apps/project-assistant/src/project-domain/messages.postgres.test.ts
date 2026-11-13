import { randomUUID } from 'node:crypto'
import { IdentitySchema, TurnIdSchema, type Result } from '@orca-cloud/project-assistant-contract'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { createTestDatabase } from '../../test-support/project-database.js'
import { appendAssistantMessage } from './messages.js'
import { appendFixtureUserMessage as appendUserMessage } from '../../test-support/message-turn.js'
import { createProjectDomain } from './project-domain.js'

const identity = IdentitySchema.parse({
  kind: 'project-assistant-user',
  issuer: 'http://localhost/auth/v1',
  subject: randomUUID()
})
const second = IdentitySchema.parse({ ...identity, subject: randomUUID() })
const outsider = IdentitySchema.parse({ ...identity, subject: randomUUID() })
function ok<T>(result: Result<T>): T {
  if (result.kind === 'error') throw new Error(result.error.code)
  return result.value
}

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'P02 real PostgreSQL message authority',
  () => {
    let database: Awaited<ReturnType<typeof createTestDatabase>>
    let domain: ReturnType<typeof createProjectDomain>
    beforeAll(async () => {
      database = await createTestDatabase()
      await database.migrate()
      domain = createProjectDomain({
        pool: database.applicationPool,
        assertProjectCanArchive: async () => {}
      })
    })
    afterAll(async () => {
      await database?.close()
    })
    async function conversation() {
      const project = ok(
        await domain.createProject({
          identity,
          input: { requestId: randomUUID(), name: 'Message project' }
        })
      )
      return ok(
        await domain.createConversation({
          identity,
          input: { projectId: project.id, requestId: randomUUID(), title: 'Messages' }
        })
      )
    }

    it('persists server authors and raw text, generates increasing sequences, and pages without duplicates', async () => {
      const thread = await conversation()
      const input = {
        identity,
        conversationId: thread.id,
        turnId: TurnIdSchema.parse(randomUUID()),
        text: '  original user text\n'
      }
      const message = await domainTransaction(database.applicationPool, (client) =>
        appendUserMessage({ ...input, client })
      )
      expect(message).toMatchObject({
        author: { kind: 'user', subject: identity.subject },
        text: input.text,
        sequence: 1
      })
      const replies = await Promise.all(
        Array.from({ length: 5 }, () =>
          domainTransaction(database.applicationPool, (client) =>
            appendUserMessage({ ...input, client })
          )
        )
      )
      expect(replies.every((item) => item.id === message.id)).toBe(true)
      await expect(
        domainTransaction(database.applicationPool, (client) =>
          appendUserMessage({ ...input, client, text: 'different' })
        )
      ).rejects.toMatchObject({ detail: { code: 'idempotency-conflict' } })
      const assistant = await domainTransaction(database.applicationPool, (client) =>
        appendAssistantMessage({ ...input, client, text: 'Answer' })
      )
      expect(assistant).toMatchObject({
        author: { kind: 'assistant', assistantId: `project-assistant:room:${thread.id}` },
        sequence: 2
      })
      const third = await domainTransaction(database.applicationPool, (client) =>
        appendUserMessage({
          ...input,
          client,
          turnId: TurnIdSchema.parse(randomUUID()),
          text: 'Follow-up'
        })
      )
      const page = ok(
        await domain.listMessages({ identity, input: { conversationId: thread.id, limit: 2 } })
      )
      expect(page.items.map((m) => m.id)).toEqual([message.id, assistant.id])
      if (!page.nextCursor) throw new Error('Missing cursor')
      await domainTransaction(database.applicationPool, (client) =>
        appendUserMessage({
          ...input,
          client,
          turnId: TurnIdSchema.parse(randomUUID()),
          text: 'Created after first page'
        })
      )
      expect(
        ok(
          await domain.listMessages({
            identity,
            input: { conversationId: thread.id, cursor: page.nextCursor }
          })
        ).items.map((m) => m.id)
      ).toEqual([third.id])
    })

    it('rejects cross-account reads, cross-project turns and cursors, and writes after archival', async () => {
      const first = await conversation()
      const otherProject = await conversation()
      const input = {
        identity,
        conversationId: first.id,
        turnId: TurnIdSchema.parse(randomUUID()),
        text: 'First'
      }
      await domainTransaction(database.applicationPool, (client) =>
        appendUserMessage({ ...input, client })
      )
      await domainTransaction(database.applicationPool, (client) =>
        appendAssistantMessage({ ...input, client, text: 'Answer' })
      )
      await expect(
        domainTransaction(database.applicationPool, (client) =>
          appendUserMessage({ ...input, client, conversationId: otherProject.id })
        )
      ).rejects.toMatchObject({ detail: { code: 'not-found' } })
      expect(
        await domain.listMessages({ identity: outsider, input: { conversationId: first.id } })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      const page = ok(
        await domain.listMessages({ identity, input: { conversationId: first.id, limit: 1 } })
      )
      if (!page.nextCursor) throw new Error('Missing cursor')
      expect(
        await domain.listMessages({
          identity,
          input: { conversationId: otherProject.id, cursor: page.nextCursor }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'invalid-input' } })
      ok(
        await domain.updateProject({
          identity,
          input: {
            projectId: first.projectId,
            requestId: randomUUID(),
            expectedRevision: 1,
            change: { kind: 'archive' }
          }
        })
      )
      await expect(
        domainTransaction(database.applicationPool, (client) =>
          appendUserMessage({ ...input, client, turnId: TurnIdSchema.parse(randomUUID()) })
        )
      ).rejects.toMatchObject({ detail: { code: 'project-archived' } })
      expect(
        ok(await domain.listMessages({ identity, input: { conversationId: first.id } })).items
      ).toHaveLength(2)
    })

    it('uses two members in an isolated fixture without a production add-member path', async () => {
      const thread = await conversation()
      const input = {
        conversationId: thread.id,
        turnId: TurnIdSchema.parse(randomUUID()),
        text: 'Shared discussion'
      }
      await database.pool.query(
        "INSERT INTO project_assistant.project_members(project_id, subject, role) VALUES ($1, $2, 'member')",
        [thread.projectId, second.subject]
      )
      expect(
        await domain.listMessages({ identity: second, input: { conversationId: thread.id } })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      await database.pool.query(
        "INSERT INTO project_assistant.conversation_participants(id, conversation_id, project_id, kind, subject) VALUES ($1, $2, $3, 'user', $4)",
        [randomUUID(), thread.id, thread.projectId, second.subject]
      )
      await domainTransaction(database.applicationPool, (client) =>
        appendUserMessage({ ...input, client, identity })
      )
      await domainTransaction(database.applicationPool, (client) =>
        appendUserMessage({
          ...input,
          client,
          identity: second,
          turnId: TurnIdSchema.parse(randomUUID())
        })
      )
      expect(
        ok(
          await domain.listMessages({ identity: second, input: { conversationId: thread.id } })
        ).items.map((m) => m.author)
      ).toEqual([
        { kind: 'user', subject: identity.subject },
        { kind: 'user', subject: second.subject }
      ])
      await expect(
        database.applicationPool.query(
          'UPDATE project_assistant.conversation_participants SET subject = $1 WHERE conversation_id = $2 AND subject = $3',
          [identity.subject, thread.id, second.subject]
        )
      ).rejects.toMatchObject({ code: '23514' })
      await expect(
        database.applicationPool.query(
          "UPDATE project_assistant.messages SET text = 'rewritten' WHERE conversation_id = $1",
          [thread.id]
        )
      ).rejects.toMatchObject({ code: '23514' })
      expect(
        ok(
          await domain.listConversations({
            identity: second,
            input: { projectId: thread.projectId }
          })
        ).items.find((item) => item.id === thread.id)
      ).toEqual(thread)
      await database.pool.query(
        "UPDATE project_assistant.project_members SET status = 'revoked' WHERE project_id = $1 AND subject = $2",
        [thread.projectId, second.subject]
      )
      expect(
        await domain.listMessages({ identity: second, input: { conversationId: thread.id } })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    })

    it('database foreign keys reject a message author from another conversation and orphan members', async () => {
      const first = await conversation()
      const secondConversation = await conversation()
      const participant = await database.pool.query(
        'SELECT id FROM project_assistant.conversation_participants WHERE conversation_id = $1 LIMIT 1',
        [first.id]
      )
      await expect(
        database.pool.query(
          'INSERT INTO project_assistant.messages(id, conversation_id, turn_id, participant_id, text, sequence) VALUES ($1, $2, $3, $4, $5, 1)',
          [
            randomUUID(),
            secondConversation.id,
            randomUUID(),
            participant.rows[0].id,
            'cross-conversation'
          ]
        )
      ).rejects.toMatchObject({ code: '23503' })
      await expect(
        database.pool.query(
          "INSERT INTO project_assistant.conversation_participants(id, conversation_id, project_id, kind, subject) VALUES ($1, $2, $3, 'user', $4)",
          [randomUUID(), first.id, first.projectId, outsider.subject]
        )
      ).rejects.toMatchObject({ code: '23503' })
      await expect(
        database.pool.query(
          "INSERT INTO project_assistant.conversation_participants(id, conversation_id, project_id, kind) VALUES ($1, $2, $3, 'assistant')",
          [randomUUID(), first.id, first.projectId]
        )
      ).rejects.toMatchObject({ code: '23514' })
    })

    it('rolls back message allocation together with a failed caller transaction', async () => {
      const thread = await conversation()
      const input = {
        identity,
        conversationId: thread.id,
        turnId: TurnIdSchema.parse(randomUUID()),
        text: 'Rolled back'
      }
      await expect(
        domainTransaction(database.applicationPool, async (client) => {
          await appendUserMessage({ ...input, client })
          throw new Error('caller failed')
        })
      ).rejects.toThrow('caller failed')
      expect(
        ok(await domain.listMessages({ identity, input: { conversationId: thread.id } })).items
      ).toHaveLength(0)
      expect(
        (
          await domainTransaction(database.applicationPool, (client) =>
            appendUserMessage({ ...input, client })
          )
        ).sequence
      ).toBe(1)
    })
  }
)
