import { randomUUID } from 'node:crypto'
import type { ProjectChangeRecorder } from './projects.js'
import {
  ConversationSchema,
  OperationSchemas,
  isWorkspaceAgentConversation,
  type Identity,
  type OperationInput
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { fail, parseCommand } from './domain-error.js'
import {
  ConversationRowsSchema,
  MaximumPositionSchema,
  conversationColumns
} from './domain-rows.js'
import { withOperationReceipt } from './operation-receipts.js'
import { nextPageCursor, readPageCursor } from './page-cursor.js'
import { requireConversation, requireProject } from './project-access.js'

export async function listConversations(
  client: PoolClient,
  identity: Identity,
  input: OperationInput<'listConversations'>
) {
  const page = parseCommand(OperationSchemas.listConversations.input, input)
  await requireProject({ client, identity, projectId: page.projectId, lock: 'shared' })
  const scope = { kind: 'conversations', subject: identity.subject, scope: page.projectId } as const
  const cursor = readPageCursor({ ...scope, cursor: page.cursor })
  const order = `CASE WHEN c.resource_id = 'project-assistant:workspace-agent:' || c.project_id::text THEN 0 ELSE c.position END`
  const maximum =
    cursor?.upper ??
    MaximumPositionSchema.parse(
      (
        await client.query<Record<string, unknown>>(
          `SELECT COALESCE(MAX(c.position), 0) AS maximum FROM project_assistant.conversations c
     JOIN project_assistant.visible_room_members cp ON cp.conversation_id = c.id
     WHERE c.project_id = $1 AND cp.kind = 'user' AND cp.subject = $2`,
          [page.projectId, identity.subject]
        )
      ).rows[0]
    ).maximum
  const rows = ConversationRowsSchema.parse(
    (
      await client.query<Record<string, unknown>>(
        `SELECT ${conversationColumns} FROM project_assistant.conversations c
     JOIN project_assistant.visible_room_members cp ON cp.conversation_id = c.id
     WHERE c.project_id = $1 AND cp.kind = 'user' AND cp.subject = $2 AND (${order}) > $3 AND c.position <= $4
     ORDER BY ${order} LIMIT $5`,
        [page.projectId, identity.subject, cursor?.after ?? -1, maximum, page.limit + 1]
      )
    ).rows
  )
  const items = rows.slice(0, page.limit)
  const last = items.at(-1)
  return {
    items: items.map(({ position: _, ...conversation }) => ConversationSchema.parse(conversation)),
    nextCursor:
      rows.length > page.limit && last
        ? nextPageCursor({
            ...scope,
            after: isWorkspaceAgentConversation(last) ? 0 : last.position,
            upper: maximum
          })
        : null
  }
}

export async function createConversation(
  client: PoolClient,
  identity: Identity,
  input: OperationInput<'createConversation'>,
  recordChange?: ProjectChangeRecorder
) {
  const command = parseCommand(OperationSchemas.createConversation.input, input)
  return withOperationReceipt({
    client,
    subject: identity.subject,
    requestId: command.requestId,
    operation: 'createConversation',
    payload: command,
    response: ConversationSchema,
    authorizeReplay: async (conversation) => {
      await requireConversation({ client, identity, conversationId: conversation.id })
    },
    execute: async () => {
      const project = await requireProject({
        client,
        identity,
        projectId: command.projectId,
        write: true
      })
      const id = randomUUID()
      await client.query(
        'INSERT INTO project_assistant.conversations(id, project_id, title, thread_id, resource_id) VALUES ($1, $2, $3, $4, $5)',
        [
          id,
          project.id,
          command.title,
          `project-assistant:thread:${id}`,
          `project-assistant:conversation:${id}`
        ]
      )
      await client.query(
        `INSERT INTO project_assistant.conversation_participants(id, conversation_id, project_id, kind, subject, assistant_id)
        VALUES ($1, $2, $3, 'user', $4, NULL), ($5, $2, $3, 'assistant', NULL, $6)`,
        [
          randomUUID(),
          id,
          project.id,
          identity.subject,
          randomUUID(),
          `project-assistant:room:${id}`
        ]
      )
      const first = ConversationRowsSchema.parse(
        (
          await client.query<Record<string, unknown>>(
            `SELECT ${conversationColumns} FROM project_assistant.conversations c WHERE c.id = $1`,
            [id]
          )
        ).rows
      )[0]
      if (!first) fail('service-unavailable')
      const { position: _, ...conversation } = first
      await recordChange?.({ client, projectId: project.id, kind: 'conversation' })
      return ConversationSchema.parse(conversation)
    }
  })
}
