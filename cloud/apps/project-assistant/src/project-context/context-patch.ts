import { randomUUID } from 'node:crypto'
import {
  ContextVersionSchema,
  ConversationIdSchema,
  EntryIdSchema,
  type ContextPatch,
  type ContextVersion,
  type Identity,
  type ProjectId
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { fail } from '../project-domain/domain-error.js'
import { readPlanVersion } from '../project-domain/plans.js'
import { requireConversation } from '../project-domain/project-access.js'

export function patchContextEntries(context: ContextVersion, patch: ContextPatch) {
  const entries = new Map(context.entries.map((entry) => [entry.id, entry]))
  for (const change of patch) {
    if (change.kind === 'add') {
      const id = EntryIdSchema.parse(randomUUID())
      entries.set(id, { id, category: change.category, text: change.text, source: change.source })
    } else {
      const entry = entries.get(change.entryId)
      if (!entry) fail('invalid-input')
      if (change.kind === 'remove') entries.delete(change.entryId)
      else entries.set(entry.id, { ...entry, text: change.text, source: change.source })
    }
  }
  const result = [...entries.values()]
  if (result.length > 500) fail('input-too-large')
  return ContextVersionSchema.shape.entries.parse(result)
}

export async function assertContextSources(input: {
  client: PoolClient
  identity: Identity
  projectId: ProjectId
  sources: ContextPatch[number]['source'][]
}) {
  const seen = new Set<string>()
  for (const source of input.sources) {
    if (source.kind === 'manual') continue
    if (source.kind === 'plan') {
      await readPlanVersion({ ...input, planId: source.planId, version: source.version })
      continue
    }
    if (seen.has(source.messageId)) continue
    seen.add(source.messageId)
    const rows = await input.client.query<Record<string, unknown>>(
      `SELECT m.conversation_id AS "conversationId" FROM project_assistant.messages m
       JOIN project_assistant.conversations c ON c.id = m.conversation_id
       JOIN project_assistant.conversation_participants cp ON cp.id = m.participant_id
       WHERE m.id = $1 AND c.project_id = $2 AND cp.kind = 'user'`,
      [source.messageId, input.projectId]
    )
    if (rows.rows.length !== 1) fail('not-found')
    const { conversationId } = z
      .object({ conversationId: ConversationIdSchema })
      .parse(rows.rows[0])
    await requireConversation({ ...input, conversationId })
  }
}
