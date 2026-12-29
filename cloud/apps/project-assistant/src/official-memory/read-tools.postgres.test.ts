import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import {
  createContextDatabase,
  contextIdentity as identity
} from '../../test-support/project-context-database.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { officialConfig } from './official-fixture.test-support.js'
import { createTencentReadTools } from './read-tools.js'
import { visibleTencentRecall } from './visible-recall.js'

it.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'rechecks original message access after a summary miss, including revocation during lookup',
  async () => {
    const database = await createContextDatabase()
    try {
      const { project, conversation, message } = await database.turn()
      const other = await database.turn(identity, project)
      const search = async (source: typeof message, revoke = false) => {
        const { tools } = createTencentReadTools({
          config: officialConfig,
          binding: {
            userKey: 'fixture',
            teamId: 'team',
            agentId: 'agent',
            taskId: 'task',
            conversationId: conversation.id
          },
          signal: new AbortController().signal,
          visibleRecall: (data) =>
            domainTransaction(database.applicationPool, (client) =>
              visibleTencentRecall(
                { client, identity, conversationId: conversation.id, projectId: project.id },
                data
              )
            ),
          transport: async (url) => {
            if (String(url).endsWith('/atomic/search'))
              return Response.json({
                code: 0,
                data: { items: [{ content: 'A rewritten question' }] }
              })
            if (revoke)
              await database.pool.query('SELECT project_assistant.revoke_private_rooms($1,$2)', [
                project.id,
                identity.subject
              ])
            const content = JSON.stringify({
              messageId: source.id,
              author: source.author,
              text: source.text
            })
            return Response.json({
              code: 0,
              data: { messages: [{ role: 'user', content }], items: [{ content: message.text }] }
            })
          }
        })
        const execute = tools.tdai_memory_search.execute
        if (!execute) throw new Error('Missing memory search')
        return execute({ query: 'question' }, { agent: { toolCallId: randomUUID() } } as never)
      }
      expect(await search(message)).toEqual({
        kind: 'tencent-memory',
        data: { messages: [{ messageId: message.id, text: 'The current question' }], entries: [] }
      })
      const empty = { kind: 'tencent-memory', data: { messages: [], entries: [] } }
      expect(await search(other.message)).toEqual(empty)
      await database.pool.query(
        'INSERT INTO project_assistant.withdrawn_messages(message_id) VALUES ($1)',
        [message.id]
      )
      expect(await search(message)).toEqual(empty)
      await expect(search(message, true)).rejects.toMatchObject({ detail: { code: 'not-found' } })
    } finally {
      await database.close()
    }
  }
)
