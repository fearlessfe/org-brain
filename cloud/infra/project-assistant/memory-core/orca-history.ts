import path from 'node:path'
import { z } from 'zod'
import { VectorStore } from '../core/store/sqlite.js'
import type { V2AuthContext } from './v2-schemas.js'
import {
  handleConversationAdd,
  handleConversationQuery,
  handleConversationSearch,
  handleConversationDelete,
  errorEnvelope,
  successEnvelope,
  type V2RouterDeps
} from './v2-router.js'

const stores = new Map<string, VectorStore>()
const RequestSchema = z
  .object({
    orca_history_v1: z.literal(true),
    orca_semantic_v1: z.literal(true),
    team_id: z.string().min(1),
    user_id: z.string().uuid(),
    agent_id: z.string().min(1),
    session_id: z.string().min(1).optional()
  })
  .passthrough()

export function closeOrcaHistoryStores() {
  for (const store of stores.values()) store.close()
  stores.clear()
}

export async function handleOrcaHistory(input: {
  action: string
  body: unknown
  auth: V2AuthContext
  requestId: string
  deps: V2RouterDeps
  dataDir: string
}) {
  const { deps, requestId } = input
  const current = deps.getStore()
  if (
    deps.deployMode !== 'standalone' ||
    !(current instanceof VectorStore) ||
    current.isDegraded() ||
    !deps.getEmbedding() ||
    !current.getCapabilities().vectorSearch
  )
    return errorEnvelope(503, 'History index capability unavailable', requestId)
  if (input.action === 'capabilities')
    return successEnvelope(
      { protocol: 'orca-history-v1', isolation: 'separate-l0-store', semantic: 'orca-semantic-v1' },
      requestId
    )
  const parsed = RequestSchema.safeParse(input.body)
  if (!parsed.success) return errorEnvelope(400, 'Invalid history request', requestId)
  const request = parsed.data
  const database = path.join(input.dataDir, 'orca-history-v1.sqlite')
  let history = stores.get(database)
  if (!history) {
    history = new VectorStore(database, current.getEmbeddingDimensions(), deps.logger)
    history.init()
    if (history.isDegraded()) {
      history.close()
      return errorEnvelope(503, 'History index unavailable', requestId)
    }
    stores.set(database, history)
  }
  // No legacy route, metadata asset, pipeline, or JSONL mirror can reach this store.
  const isolated: V2RouterDeps = {
    ...deps,
    getStore: () => history,
    getStorage: () => undefined,
    deployMode: 'service',
    resolveStore: undefined,
    resolveStorage: undefined,
    getMetadataService: undefined,
    notifyPipeline: undefined,
    quotaManager: undefined,
    requestIsolation: {
      teamId: request.team_id,
      userId: request.user_id,
      agentId: request.agent_id,
      sessionId: request.session_id ?? 'default'
    },
    requestIsolationMissing: []
  }
  switch (input.action) {
    case 'add':
      return handleConversationAdd(request, input.auth, requestId, isolated)
    case 'query':
      return handleConversationQuery(request, input.auth, requestId, isolated)
    case 'search':
      return handleConversationSearch(request, input.auth, requestId, isolated)
    case 'delete':
      return handleConversationDelete(request, input.auth, requestId, isolated)
    default:
      return errorEnvelope(404, 'Unknown history operation', requestId)
  }
}
