import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { OperationSchemas } from '@orca-cloud/project-assistant-contract'
import { createBackendHttpFixture } from '../../test-support/backend-http-fixture.js'
import { recalledConversationMessages, searchCandidates } from './tencent-search-sources.js'

it.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'resolves Tencent envelopes only to visible originals at the start of the attempt',
  async () => {
    const f = await createBackendHttpFixture()
    try {
      const project = OperationSchemas.createProject.output.parse(
        (await f.call('createProject', { name: 'Attribution', requestId: randomUUID() })).body
      )
      async function room(title: string) {
        return OperationSchemas.createConversation.output.parse(
          (
            await f.call('createConversation', {
              projectId: project.id,
              title,
              requestId: randomUUID()
            })
          ).body
        ).id
      }
      const sourceRoom = await room('Discussion')
      const otherRoom = await room('Independent discussion')
      const text = 'Same words, including a quoted "term"\nand another line.'
      async function submit(conversationId: string) {
        const turn = OperationSchemas.submitTurn.output.parse(
          (
            await f.call('submitTurn', {
              conversationId,
              mode: { kind: 'chat' },
              text,
              requestId: randomUUID()
            })
          ).body
        )
        await expect
          .poll(
            async () =>
              OperationSchemas.getTurn.output.parse(
                (await f.call('getTurn', { turnId: turn.id })).body
              ).attempt.state.kind
          )
          .toBe('completed')
        return turn.messageId
      }
      const first = await submit(sourceRoom)
      const foreign = await submit(otherRoom)
      const client = await f.database.applicationPool.connect()
      try {
        const now = async () => {
          const { rows } = await client.query<{ time: string }>(
            'SELECT clock_timestamp()::text AS time'
          )
          if (!rows[0]) throw new Error('Database clock unavailable')
          return rows[0].time
        }
        const cutoff = await now()
        const second = await submit(sourceRoom)
        const latest = await now()
        const envelope = (messageId: string) => ({
          role: 'user',
          content: JSON.stringify({ messageId, author: { kind: 'user', subject: f.subject }, text })
        })
        async function search(hits: unknown[], start: string) {
          return recalledConversationMessages(
            client,
            sourceRoom,
            start,
            'unrelated retrieval query',
            searchCandidates({ messages: hits })
          )
        }
        expect(
          (await search([envelope(first), envelope(foreign), envelope(second)], cutoff)).map(
            (x) => x.ref
          )
        ).toEqual(['message:' + first])
        expect(await search([{ content: text }], latest)).toEqual([])
        expect((await search([envelope(second)], latest)).map((x) => x.ref)).toEqual([
          'message:' + second
        ])
        await f.database.pool.query(
          'INSERT INTO project_assistant.withdrawn_messages(message_id) VALUES($1)',
          [second]
        )
        expect(await search([envelope(second), envelope(foreign)], latest)).toEqual([])
      } finally {
        client.release()
      }
    } finally {
      await f.close()
    }
  },
  30000
)
