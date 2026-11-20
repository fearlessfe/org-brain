import { AuthorSchema, MessageIdSchema } from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { z } from 'zod'

const hitSchema = z.object({
  role: z.enum(['user', 'assistant']).optional(),
  content: z.string().min(1).max(256_000)
})
const legacyHitSchema = z.object({ content: z.string().min(1).max(128_000) }).strict()
const envelopeSchema = z
  .object({
    messageId: MessageIdSchema,
    author: AuthorSchema,
    text: z.string().min(1).max(128_000)
  })
  .strict()
export type SearchCandidate = {
  id: string | null
  author: string | null
  original: string
}
function postgresText(value: string) {
  return value.isWellFormed() && !value.includes('\u0000')
}
export function searchCandidates(data: unknown): SearchCandidate[] {
  const hits = z.object({ messages: z.array(z.unknown()) }).safeParse(data)
  if (!hits.success) return []
  const candidates: SearchCandidate[] = []
  for (const raw of hits.data.messages.slice(0, 10)) {
    const hit = hitSchema.safeParse(raw)
    if (!hit.success) continue
    if (candidates.length >= 256) break
    const { role, content } = hit.data
    // Older responses carry only original text. The query accepts a unique visible match.
    if (role === undefined && legacyHitSchema.safeParse(raw).success && postgresText(content)) {
      candidates.push({ id: null, author: null, original: content })
      continue
    }
    // Tencent joins Orca's user input blocks with LF. Model output cannot attest to a user's message.
    if (role !== 'user') continue
    for (const line of content.split('\n', 256)) {
      if (candidates.length >= 256) return candidates
      if (!line.startsWith('{"messageId":')) continue
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        continue
      }
      const result = envelopeSchema.safeParse(parsed)
      if (!result.success || result.data.author.kind !== 'user') continue
      const { messageId, author, text } = result.data
      if (!postgresText(text) || JSON.stringify({ messageId, author, text }) !== line) continue
      candidates.push({ id: messageId, author: author.subject, original: text })
    }
  }
  return candidates
}

export async function recalledConversationMessages(
  client: PoolClient,
  conversationId: string,
  started: string,
  query: string,
  candidates: SearchCandidate[]
) {
  const result = await client.query<{ ref: string; excerpt: string; recalled: boolean }>(
    `WITH visible AS NOT MATERIALIZED (
              SELECT m.id,m.text,m.sequence,cp.kind,cp.subject FROM project_assistant.messages m
              JOIN project_assistant.conversation_participants cp ON cp.id=m.participant_id AND cp.conversation_id=m.conversation_id
              WHERE m.conversation_id=$1 AND m.created_at<=$2 AND NOT EXISTS (
                SELECT 1 FROM project_assistant.withdrawn_messages w WHERE w.message_id=m.id)
            ), hits AS (
              SELECT * FROM jsonb_to_recordset($4::jsonb) AS c(id uuid,author uuid,original text)
            ), recalled AS (
              SELECT m.id FROM hits c JOIN visible m ON c.id=m.id AND m.kind='user'
                AND c.author=m.subject AND c.original=m.text
              UNION
              SELECT min(m.id::text)::uuid FROM (SELECT DISTINCT original FROM hits WHERE id IS NULL) c
              JOIN visible m ON m.text=c.original
              GROUP BY c.original HAVING count(*)=1
            )
            SELECT 'message:'||m.id::text AS ref,left(m.text,500) AS excerpt,r.id IS NOT NULL AS recalled
            FROM visible m LEFT JOIN recalled r ON r.id=m.id
            WHERE r.id IS NOT NULL OR strpos(lower(m.text),lower($3))>0
            ORDER BY recalled DESC,m.sequence DESC LIMIT 10`,
    [conversationId, started, query, JSON.stringify(candidates)]
  )
  return result.rows
}
