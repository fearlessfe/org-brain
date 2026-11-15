import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { VectorStore } from '/app/src/core/store/sqlite.ts'
import { handleOrcaHistory, closeOrcaHistoryStores } from '/app/src/gateway/orca-history.ts'
import { handleConversationQuery, handleConversationSearch } from '/app/src/gateway/v2-router.ts'
const directory = await mkdtemp(path.join(tmpdir(), 'orca-history-proof-'))
const current = new VectorStore(path.join(directory, 'vectors.db'), 2)
current.init()
const scope = {
  team_id: 'history-proof',
  user_id: '11111111-1111-4111-8111-111111111111',
  agent_id: 'project-assistant:history-proof'
}
const logger = { warn() {}, info() {}, error() {}, debug() {} }
const deps = {
  getStore: () => current,
  getEmbedding: () => ({ embed: async () => new Float32Array([1, 0]) }),
  getStorage: () => undefined,
  deployMode: 'standalone',
  logger,
  requestIsolation: { teamId: scope.team_id, userId: scope.user_id, agentId: scope.agent_id },
  requestIsolationMissing: []
}
const auth = { apiKey: 'proof', serviceId: 'proof' }
const content = JSON.stringify({
  format: 'orca-project-memory-v2',
  scope: { subject: scope.user_id, projectId: '22222222-2222-4222-8222-222222222222' },
  requestId: '33333333-3333-4333-8333-333333333333',
  generation: 0,
  record: { recordId: 'original', text: 'Earlier React decision', sources: [] }
})
const invoke = (action, body = {}) =>
  handleOrcaHistory({
    action,
    body: { ...scope, orca_history_v1: true, orca_semantic_v1: true, ...body },
    auth,
    requestId: 'proof',
    deps,
    dataDir: directory
  })
try {
  assert.equal((await invoke('capabilities')).data.protocol, 'orca-history-v1')
  const added = await invoke('add', {
    session_id: 'source-session',
    messages: [{ role: 'user', content }]
  })
  assert.equal(added.code, 0)
  const id = added.data.accepted_ids[0]
  const query = { ...scope, limit: 10, offset: 0, orca_semantic_v1: true }
  assert.equal((await handleConversationQuery(query, auth, 'proof', deps)).data.messages.length, 0)
  assert.equal(
    (await handleConversationSearch({ ...query, query: 'React' }, auth, 'proof', deps)).data
      .messages.length,
    0
  )
  assert.equal((await invoke('query', { limit: 10, offset: 0 })).data.messages.length, 1)
  assert.equal((await invoke('search', { query: 'React', limit: 10 })).data.messages[0].id, id)
  assert.equal(
    (
      await invoke('search', {
        query: 'React',
        limit: 10,
        user_id: '44444444-4444-4444-8444-444444444444'
      })
    ).data.messages.length,
    0
  )
  closeOrcaHistoryStores()
  assert.equal((await invoke('query', { limit: 10, offset: 0 })).data.messages.length, 1)
  assert.equal(
    (await invoke('delete', { session_id: 'source-session', message_ids: [id] })).data
      .deleted_count,
    1
  )
  assert.equal((await invoke('query', { limit: 10, offset: 0 })).data.messages.length, 0)
  console.log(
    JSON.stringify({
      kind: 'passed',
      checks: [
        'same-instance-isolated-l0',
        'legacy-query-empty',
        'legacy-semantic-search-empty',
        'history-search',
        'scope-isolation',
        'restart',
        'delete'
      ]
    })
  )
} finally {
  closeOrcaHistoryStores()
  current.close()
  await rm(directory, { recursive: true, force: true })
}
