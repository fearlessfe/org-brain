import { z } from 'zod'
import {
  ConversationIdSchema,
  type Identity,
  type SnapshotId
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { fail } from '../project-domain/domain-error.js'
import { requireConversation } from '../project-domain/project-access.js'

export async function assertSnapshotSources(input: {
  client: PoolClient
  identity: Identity
  snapshotId: SnapshotId
}) {
  const result = await input.client.query<Record<string, unknown>>(
    `SELECT payload->'currentMessage'->>'conversationId' AS conversation,
      COALESCE((SELECT jsonb_agg(source->>'conversationId') FROM jsonb_array_elements(payload->'memory'->'records') record,
        jsonb_array_elements(record->'sources') source WHERE source->>'kind'='discussion'),'[]'::jsonb) AS rooms
     FROM project_assistant.context_snapshots WHERE id=$1`,
    [input.snapshotId]
  )
  if (!result.rows[0]) fail('not-found')
  const row = z
    .object({ conversation: ConversationIdSchema, rooms: z.array(ConversationIdSchema) })
    .parse(result.rows[0])
  for (const conversationId of new Set([row.conversation, ...row.rooms]))
    await requireConversation({ ...input, conversationId })
}
