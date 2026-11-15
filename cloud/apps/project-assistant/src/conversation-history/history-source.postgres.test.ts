import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import { checkpointDatabase } from '../../test-support/checkpoint-database.js'
import {
  contextIdentity as identity,
  otherContextIdentity as other,
  contextOk as ok
} from '../../test-support/project-context-database.js'

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'bounded original message reads',
  () => {
    let db: Awaited<ReturnType<typeof checkpointDatabase>>
    beforeAll(async () => {
      db = await checkpointDatabase()
    })
    afterAll(async () => {
      await db?.close()
    })
    it('reads a known message across background changes, then denies withdrawal and foreign readers', async () => {
      const turn = await db.send('Original discussion before formal background changed')
      await db.finish(turn)
      ok(
        await db.contextDomain.patchContext({
          identity,
          input: {
            projectId: turn.project.id,
            expectedVersion: 0,
            requestId: crypto.randomUUID(),
            patch: [
              { kind: 'add', category: 'decision', text: 'New choice', source: { kind: 'manual' } }
            ]
          }
        })
      )
      expect(
        ok(await db.domain.getMessage({ identity, input: { messageId: turn.message.id } }))
      ).toEqual(turn.message)
      expect(
        ok(await db.contextDomain.getTurnSnapshot({ identity, input: { turnId: turn.turnId } }))
          .currentMessage.id
      ).toBe(turn.message.id)
      expect(
        await db.domain.getMessage({ identity: other, input: { messageId: turn.message.id } })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      await db.pool.query(
        'INSERT INTO project_assistant.withdrawn_messages(message_id) VALUES($1)',
        [turn.message.id]
      )
      expect(
        await db.domain.getMessage({ identity, input: { messageId: turn.message.id } })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      expect(
        (
          await db.applicationPool.query('SELECT id FROM project_assistant.messages WHERE id=$1', [
            turn.message.id
          ])
        ).rows
      ).toHaveLength(0)
      expect(
        (
          await db.applicationPool.query(
            'SELECT message_id FROM project_assistant.memory_discussion_messages WHERE turn_id=$1',
            [turn.turnId]
          )
        ).rows
      ).toHaveLength(0)
      expect(
        await db.contextDomain.getTurnSnapshot({ identity, input: { turnId: turn.turnId } })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    })
  }
)
