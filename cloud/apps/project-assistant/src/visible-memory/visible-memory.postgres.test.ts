import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import {
  contextIdentity as owner,
  otherContextIdentity as reader,
  contextOk as ok,
  createContextDatabase
} from '../../test-support/project-context-database.js'
import { createVisibleMemory } from './index.js'

it.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'filters private and withdrawn memory before pagination, including on the next page',
  async () => {
    const db = await createContextDatabase()
    try {
      const { project, conversation, message } = await db.turn()
      ok(
        await db.contextDomain.patchContext({
          identity: owner,
          input: {
            projectId: project.id,
            requestId: randomUUID(),
            expectedVersion: 0,
            patch: [
              { kind: 'add', category: 'decision', text: '导入', source: { kind: 'manual' } },
              {
                kind: 'add',
                category: 'constraint',
                text: '批量导入限制',
                source: { kind: 'message', messageId: message.id }
              }
            ]
          }
        })
      )
      const { searchVisibleMemory } = createVisibleMemory(db.applicationPool)
      const search = async (cursor?: string) =>
        ok(
          await searchVisibleMemory({
            identity: reader,
            input: { query: '导入', limit: 1, cursor }
          })
        )
      expect(await search()).toEqual({ items: [], nextCursor: null })
      await db.pool.query(
        "INSERT INTO project_assistant.project_members(project_id,subject,role) VALUES ($1,$2,'member')",
        [project.id, reader.subject]
      )
      const initial = await search()
      expect(initial.items.map((item) => item.entry.text)).toEqual(['导入'])
      expect(initial.nextCursor).toBeNull()
      await db.pool.query(
        `INSERT INTO project_assistant.conversation_participants(id, project_id,conversation_id,kind,subject)
          VALUES ($1,$2,$3,'user',$4)`,
        [randomUUID(), project.id, conversation.id, reader.subject]
      )
      const { nextCursor } = await search()
      if (!nextCursor) throw new Error('Expected a second result after granting room access')
      expect((await search(nextCursor)).items.map((item) => item.entry.text)).toEqual([
        '批量导入限制'
      ])
      await db.pool.query(
        'INSERT INTO project_assistant.withdrawn_messages(message_id) VALUES ($1)',
        [message.id]
      )
      expect(await search(nextCursor)).toEqual({ items: [], nextCursor: null })
      expect((await search()).nextCursor).toBeNull()
    } finally {
      await db.close()
    }
  }
)
