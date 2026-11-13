import { z } from 'zod'
import type { IMemoryStore, IsolationFilter } from '../core/store/types.js'
import type { EmbeddingService } from '../core/store/embedding.js'
import { VectorStore } from '../core/store/sqlite.js'

const semanticRequest = z.object({ orca_semantic_v1: z.literal(true) })
const sourceEnvelope = z.object({
  format: z.enum(['orca-project-memory-v1', 'orca-project-memory-v2']),
  record: z.object({ text: z.string().min(1).max(8192) })
})
const scopeSchema = z.object({
  teamId: z.string().min(1),
  userId: z.string().min(1),
  agentId: z.string().min(1),
  sessionId: z.string().min(1).optional(),
  taskId: z.string().optional()
})
const resultSchema = z.object({
  id: z.string(),
  role: z.literal('user'),
  content: z.string(),
  timestamp: z.string(),
  score: z.number().finite(),
  session_id: z.string(),
  team_id: z.string(),
  user_id: z.string(),
  agent_id: z.string()
})

export function requestsSemanticVerification(body: unknown) {
  return semanticRequest.safeParse(body).success
}

function verifiedStore(store: IMemoryStore | undefined) {
  if (
    !(store instanceof VectorStore) ||
    store.isDegraded() ||
    !store.getCapabilities().vectorSearch
  )
    throw new Error('Verified vector store unavailable')
  return store
}

export function indexedProof(store: IMemoryStore, ids: string[]) {
  if (!(store instanceof VectorStore)) return undefined
  const sqlite = verifiedStore(store)
  const read = sqlite
    .getRawDb()
    .prepare(
      'SELECT vec_distance_cosine(embedding, embedding) AS distance FROM l0_vec WHERE record_id = ?'
    )
  return { indexed_ids: ids.filter((id) => read.get(id)?.distance === 0) }
}

export async function embedVerifiedSource(
  store: IMemoryStore,
  embedding: EmbeddingService | undefined,
  content: string
) {
  const sqlite = verifiedStore(store)
  if (!embedding) throw new Error('Embedding unavailable')
  const source = sourceEnvelope.parse(JSON.parse(content))
  const vector = await embedding.embed(source.record.text)
  validateVector(vector, sqlite.getEmbeddingDimensions())
  return vector
}

function validateVector(vector: Float32Array, dimensions: number) {
  if (
    vector.length !== dimensions ||
    !vector.every(Number.isFinite) ||
    !vector.some((v) => v !== 0)
  )
    throw new Error('Invalid semantic vector')
}

export async function searchVerifiedVectors(input: {
  store: IMemoryStore | undefined
  embedding: EmbeddingService | undefined
  query: string
  limit: number
  filter: IsolationFilter | undefined
}) {
  const sqlite = verifiedStore(input.store)
  if (!input.embedding) throw new Error('Embedding unavailable')
  const scope = scopeSchema.parse(input.filter)
  const vector = await input.embedding.embed(input.query)
  validateVector(vector, sqlite.getEmbeddingDimensions())
  const clauses = ['team_id = ?', 'user_id = ?', 'agent_id = ?']
  const bindings = [scope.teamId, scope.userId, scope.agentId]
  if (scope.sessionId !== undefined) {
    clauses.push('session_id = ?')
    bindings.push(scope.sessionId)
  }
  if (scope.taskId !== undefined) {
    clauses.push('task_id = ?')
    bindings.push(scope.taskId)
  }
  const where = clauses.join(' AND ')
  const bounded = sqlite
    .getRawDb()
    .prepare(`SELECT record_id FROM l0_conversations WHERE ${where} LIMIT 1001`)
    .all(...bindings)
  if (bounded.length > 1000) throw new Error('Semantic scope exceeds verified boundary')
  // Exact scoped distance avoids this sqlite-vec build's post-KNN IN filtering.
  const rows = sqlite
    .getRawDb()
    .prepare(`
    WITH scoped AS MATERIALIZED (
      SELECT * FROM l0_conversations WHERE ${where}
    )
    SELECT m.record_id AS id, m.role, m.message_text AS content, m.recorded_at AS timestamp,
      1 - vec_distance_cosine(v.embedding, ?) AS score,
      m.session_id, m.team_id, m.user_id, m.agent_id
    FROM scoped m CROSS JOIN l0_vec v ON v.record_id = m.record_id
    ORDER BY score DESC, m.record_id LIMIT ?
  `)
    .all(...bindings, Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength), input.limit)
  return resultSchema.array().max(input.limit).parse(rows)
}
