import { z } from 'zod'
import {
  ConversationIdSchema,
  ContextSourceSchema,
  ProjectIdSchema,
  type Identity,
  type SnapshotId
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { assertContextSources } from '../project-context/context-patch.js'
import { fail } from '../project-domain/domain-error.js'
import { requireConversation } from '../project-domain/project-access.js'

export async function assertSnapshotSources(input: {
  client: PoolClient
  identity: Identity
  snapshotId: SnapshotId
}) {
  const result = await input.client.query<Record<string, unknown>>(
    `SELECT payload->'currentMessage'->>'conversationId' AS conversation, project_id AS "projectId",
      COALESCE((SELECT jsonb_agg(item->'source') FROM jsonb_array_elements(
        (payload->'context'->'entries') || COALESCE(payload->'context'->'change'->'operations','[]'::jsonb)
      ) item),'[]'::jsonb) || COALESCE((SELECT jsonb_agg(source->'source')
        FROM jsonb_array_elements(payload->'memory'->'records') record, jsonb_array_elements(record->'sources') source
        WHERE source ? 'source'),'[]'::jsonb) AS sources,
      COALESCE((SELECT jsonb_agg(source->>'conversationId') FROM jsonb_array_elements(payload->'memory'->'records') record,
        jsonb_array_elements(record->'sources') source WHERE source->>'kind'='discussion'),'[]'::jsonb) AS rooms
     FROM project_assistant.context_snapshots WHERE id=$1`,
    [input.snapshotId]
  )
  if (!result.rows[0]) fail('not-found')
  const row = z
    .object({
      conversation: ConversationIdSchema,
      projectId: ProjectIdSchema,
      sources: z.array(ContextSourceSchema),
      rooms: z.array(ConversationIdSchema)
    })
    .parse(result.rows[0])
  await assertContextSources({
    ...input,
    projectId: row.projectId,
    conversationId: row.conversation,
    sources: row.sources
  })
  for (const conversationId of new Set([row.conversation, ...row.rooms]))
    await requireConversation({ ...input, conversationId })
}
