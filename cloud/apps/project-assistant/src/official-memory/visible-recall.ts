import type { MessageId, ContextEntry } from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'
import { searchCandidates } from '../project-domain/tencent-search-sources.js'
import { requireConversation } from '../project-domain/project-access.js'
import { getContextVersion } from '../project-context/context-versions.js'
import type { ContextAudience } from '../project-context/context-visibility.js'

const content = z.object({ content: z.string().min(1).max(128000) })
const items = z.object({ items: z.array(z.unknown()).max(256) })

export async function visibleTencentRecall(
  input: ContextAudience & Required<Pick<ContextAudience, 'conversationId'>>,
  data: unknown
) {
  const { project } = await requireConversation({ ...input, lock: 'shared' })
  const candidates = searchCandidates(data)
  const records = items.safeParse(data)
  const excerpts = new Set<string>()
  // Derived memories without source IDs may contribute only text independently visible in Orca.
  for (const record of records.success ? records.data.items : [data]) {
    const parsed = content.safeParse(record)
    if (parsed.success && parsed.data.content.isWellFormed() && !parsed.data.content.includes('\0'))
      excerpts.add(parsed.data.content)
  }
  for (const original of excerpts) candidates.push({ id: null, author: null, original })
  if (!candidates.length) return { messages: [], entries: [] }

  const messages = await input.client.query<{ messageId: MessageId; text: string }>(
    `WITH hits AS (SELECT * FROM jsonb_to_recordset($4::jsonb) AS hit(id uuid,author uuid,original text))
     SELECT DISTINCT ON (hits.original) m.id AS "messageId", m.text FROM hits
     JOIN project_assistant.messages m ON m.text=hits.original AND (hits.id IS NULL OR hits.id=m.id)
     JOIN project_assistant.conversations c ON c.id=m.conversation_id AND c.project_id=$1
     JOIN project_assistant.conversation_participants author ON author.id=m.participant_id AND author.kind='user'
     JOIN project_assistant.visible_room_members reader ON reader.conversation_id=c.id AND reader.subject=$2
     WHERE (hits.author IS NULL OR hits.author=author.subject) AND (c.id=$3 OR c.is_general OR c.is_workspace_agent)
     AND NOT EXISTS (SELECT 1 FROM project_assistant.withdrawn_messages w WHERE w.message_id=m.id)
     ORDER BY hits.original,m.id LIMIT 10`,
    [project.id, input.identity.subject, input.conversationId, JSON.stringify(candidates)]
  )
  let entries: Pick<ContextEntry, 'id' | 'text'>[] = []
  if (excerpts.size) {
    const context = await getContextVersion({ ...input, projectId: project.id })
    entries = context.entries
      .filter((entry) => excerpts.has(entry.text))
      .slice(0, 10)
      .map(({ id, text }) => ({ id, text }))
  }
  return { messages: messages.rows, entries }
}
