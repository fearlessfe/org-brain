import assert from 'node:assert/strict'
import { VectorStore } from '/app/src/core/store/sqlite.ts'
import {
  indexedProof,
  searchVerifiedVectors,
  embedVerifiedSource
} from '/app/src/gateway/orca-semantic.ts'
const store = new VectorStore('/tmp/orca-vector-verification.db', 2)
store.init()
const scope = { teamId: 'test-team', userId: 'test-user', agentId: 'test-agent' }
const vector = new Float32Array([1, 0])
const embedding = { embed: async () => vector }
const row = (id, overrides = {}) => ({
  id,
  sessionKey: 'source-session',
  sessionId: 'source-session',
  ...scope,
  role: 'user',
  messageText: id,
  recordedAt: new Date().toISOString(),
  timestamp: Date.now(),
  ...overrides
})
assert.equal(store.upsertL0(row('authorized'), new Float32Array([0.8, 0.6])), true)
for (let i = 0; i < 200; i++)
  assert.equal(store.upsertL0(row(`foreign-${i}`, { teamId: 'foreign' }), vector), true)
assert.equal(store.upsertL0(row('metadata-only'), undefined), true)
assert.deepEqual(indexedProof(store, ['authorized', 'metadata-only', 'missing']), {
  indexed_ids: ['authorized']
})
const search = (filter = scope) =>
  searchVerifiedVectors({ store, embedding, query: 'meaning', limit: 1, filter })
assert.deepEqual(
  (await search()).map((r) => r.id),
  ['authorized']
)
for (const field of ['teamId', 'userId', 'agentId', 'sessionId']) {
  assert.equal((await search({ ...scope, [field]: 'absent' })).length, 0)
}
await assert.rejects(
  searchVerifiedVectors({
    store,
    embedding: {
      embed: async () => {
        throw Error('private')
      }
    },
    query: 'meaning',
    limit: 1,
    filter: scope
  })
)
for (let i = 0; i < 1002; i++) {
  assert.equal(
    store.upsertL0(
      row(`large-${i}`, { teamId: 'large-team' }),
      new Float32Array(i === 1001 ? [1, 0] : [0, 1])
    ),
    true
  )
}
assert.deepEqual(
  (await search({ ...scope, teamId: 'large-team' })).map((r) => r.id),
  ['large-1001']
)
await assert.rejects(
  searchVerifiedVectors({
    store,
    embedding: { embed: async () => new Float32Array([0, 0]) },
    query: 'meaning',
    limit: 1,
    filter: scope
  })
)
await assert.rejects(
  searchVerifiedVectors({
    store,
    embedding: { embed: async () => new Float32Array([1, 2, 3]) },
    query: 'meaning',
    limit: 1,
    filter: scope
  })
)
await assert.rejects(
  searchVerifiedVectors({ store, embedding, query: 'meaning', limit: 1, filter: {} })
)
for (const format of ['orca-project-memory-v1', 'orca-project-memory-v2']) {
  let inputSeen
  await embedVerifiedSource(
    store,
    {
      embed: async (text) => {
        inputSeen = text
        return vector
      }
    },
    JSON.stringify({ format, record: { text: 'source text' } })
  )
  assert.equal(inputSeen, 'source text')
}
await assert.rejects(
  embedVerifiedSource(
    store,
    embedding,
    JSON.stringify({ format: 'unknown', record: { text: 'source text' } })
  )
)
store.close()
const reopened = new VectorStore('/tmp/orca-vector-verification.db', 2)
reopened.init()
assert.deepEqual(indexedProof(reopened, ['authorized']), { indexed_ids: ['authorized'] })
assert.equal(reopened.deleteL0('authorized', scope), true)
assert.deepEqual(indexedProof(reopened, ['authorized']), { indexed_ids: [] })
assert.equal(
  (
    await searchVerifiedVectors({
      store: reopened,
      embedding,
      query: 'meaning',
      limit: 1,
      filter: scope
    })
  ).length,
  0
)
reopened.close()
console.log(
  JSON.stringify({
    kind: 'passed',
    checks: [
      'stored-vector-proof',
      '1002-record-scoped-semantic-search',
      'metadata-only-rejected',
      'scope-before-top-k-200-foreign-records',
      'four-scope-boundaries',
      'embedding-failure',
      'zero-vector',
      'dimension-mismatch',
      'missing-scope',
      'source-text-only',
      'discussion-envelope-v2',
      'unknown-envelope-rejected',
      'reopen-persistence',
      'vector-delete'
    ]
  })
)
