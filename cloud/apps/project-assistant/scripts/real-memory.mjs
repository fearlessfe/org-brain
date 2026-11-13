import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createMemoryCoreClient } from '../dist/project-memory/memory-core-client.js'
import { MemoryWriteSchema } from '../dist/ports/memory.js'
import { memoryCoreSession } from '../dist/project-memory/memory-core-contract.js'

const required = [
  'PROJECT_ASSISTANT_MEMORY_URL',
  'PROJECT_ASSISTANT_MEMORY_API_KEY',
  'PROJECT_ASSISTANT_MEMORY_SERVICE_ID'
]
if (required.some((name) => !process.env[name])) {
  process.stdout.write(
    JSON.stringify({
      status: 'not-executed',
      reason: 'Missing MemoryCore test configuration',
      required
    }) + '\n'
  )
  process.exit(1)
}
const config = {
  url: process.env.PROJECT_ASSISTANT_MEMORY_URL,
  apiKey: process.env.PROJECT_ASSISTANT_MEMORY_API_KEY,
  serviceId: process.env.PROJECT_ASSISTANT_MEMORY_SERVICE_ID,
  teamPrefix: `orca-project-assistant-p04-${randomUUID()}-`,
  timeoutMs: 15_000,
  recallMode: 'keyword'
}
const client = createMemoryCoreClient(config)
const signal = () => AbortSignal.timeout(30_000)
const scope = { subject: randomUUID(), projectId: randomUUID() }
const source = { ...scope, entryId: randomUUID(), contextVersion: 7, source: { kind: 'manual' } }
const marker = `p04-cobalt-${randomUUID()}`
const pending = []
const checks = {}
let health
let failed = false
let cleanupStage = 'not-started'
let atomicSummary
const testScope = {
  teamId: `${config.teamPrefix}${scope.projectId}`,
  subject: scope.subject,
  projectId: scope.projectId
}
process.stdout.write(
  JSON.stringify({ task: 'P04', probe: 'owned-test-scope', ...testScope }) + '\n'
)
async function raw(action, payload, layer = 'conversation') {
  const response = await fetch(new URL(`/v3/${layer}/${action}`, config.url), {
    method: 'POST',
    redirect: 'error',
    signal: signal(),
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'x-tdai-service-id': config.serviceId,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      team_id: `${config.teamPrefix}${scope.projectId}`,
      user_id: scope.subject,
      agent_id: `project-assistant:${scope.projectId}`,
      ...payload
    })
  })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.code, 0)
  return body.data
}
function nextWrite() {
  const value = MemoryWriteSchema.parse({
    scope,
    requestId: randomUUID(),
    generation: 1,
    record: {
      recordId: randomUUID(),
      text: `${marker}: Confirmed milestone uses copper-colored rail transport.`,
      sources: [source]
    }
  })
  pending.push(value)
  return value
}
try {
  health = await client.health(signal())
  const value = nextWrite()
  const first = await client.write({ ...value, signal: signal() })
  assert.equal(first.kind, 'applied')
  const replay = await client.write({ ...value, signal: signal() })
  assert.deepEqual(replay, first)
  checks.serialReplayReconciled = true
  assert.equal(
    (
      await client.write({
        ...value,
        record: { ...value.record, text: 'conflicting replacement' },
        signal: signal()
      })
    ).kind,
    'rejected'
  )
  checks.changedReplayRejected = true
  const found = await client.read({
    kind: 'search',
    scope,
    text: marker,
    limit: 100,
    signal: signal()
  })
  assert.equal(found.kind, 'available')
  assert.equal(found.mode, 'keyword')
  assert.deepEqual(found.records[0]?.sources, [source])
  checks.crossSessionKeywordAndSources = true
  for (const changedScope of [
    { ...scope, projectId: randomUUID() },
    { ...scope, subject: randomUUID() }
  ]) {
    const isolated = await client.read({
      kind: 'search',
      scope: changedScope,
      text: marker,
      limit: 100,
      signal: signal()
    })
    assert.equal(isolated.kind, 'available')
    assert.equal(isolated.records.length, 0)
  }
  checks.otherProjectAndSubjectFiltered = true
  const unauthenticated = createMemoryCoreClient({
    ...config,
    apiKey: `invalid-p04-${randomUUID()}`
  })
  assert.equal((await unauthenticated.write({ ...value, signal: signal() })).kind, 'rejected')
  checks.invalidCredentialRejected = true

  const duplicate = nextWrite()
  const payload = {
    session_id: memoryCoreSession(duplicate),
    messages: [
      { role: 'user', content: JSON.stringify({ format: 'orca-project-memory-v1', ...duplicate }) }
    ]
  }
  const one = await raw('add', payload)
  const two = await raw('add', payload)
  assert.notEqual(one.accepted_ids[0], two.accepted_ids[0])
  const reconciled = await client.read({ kind: 'lookup', ...duplicate, signal: signal() })
  assert.equal(reconciled.kind, 'applied')
  assert.equal(reconciled.recordIds.length, 2)
  checks.rawDuplicatesHaveDistinctIds = true
  checks.allDuplicateIdsReconciled = true

  const lost = nextWrite()
  const realFetch = globalThis.fetch
  let discarded = false
  try {
    globalThis.fetch = async (...args) => {
      const response = await realFetch(...args)
      if (new URL(String(args[0])).pathname === '/v3/conversation/add') {
        assert.equal(response.status, 200)
        await response.arrayBuffer()
        discarded = true
        throw new TypeError('P04 deliberately discarded the committed write response')
      }
      return response
    }
    assert.deepEqual(await client.write({ ...lost, signal: signal() }), {
      kind: 'unverifiable',
      reason: 'unavailable'
    })
  } finally {
    globalThis.fetch = realFetch
  }
  assert.equal(discarded, true)
  const afterLoss = await client.read({ kind: 'lookup', ...lost, signal: signal() })
  assert.equal(afterLoss.kind, 'applied')
  assert.equal(afterLoss.recordIds.length, 1)
  checks.actualCommittedResponseLossReconciled = true

  const semantic = createMemoryCoreClient({ ...config, recallMode: 'semantic' })
  assert.deepEqual(
    await semantic.read({
      kind: 'search',
      scope,
      text: 'What transit technology was selected?',
      limit: 10,
      signal: signal()
    }),
    { kind: 'degraded', reason: 'unsupported', records: [] }
  )
  checks.semanticNotMisreportedAsKeyword = true
} catch {
  failed = true
} finally {
  try {
    cleanupStage = 'conversation-delete'
    for (const value of pending) {
      const observed = await client.read({ kind: 'lookup', ...value, signal: signal() })
      if (observed.kind === 'not-observed') continue
      assert.equal(observed.kind, 'applied')
      const deleted = await client.delete({
        scope,
        requestId: randomUUID(),
        generation: 2,
        sources: value.record.sources,
        recordIds: observed.recordIds,
        signal: signal()
      })
      assert.equal(deleted.kind, 'applied')
    }
    cleanupStage = 'conversation-recheck'
    const remaining = await client.read({
      kind: 'search',
      scope,
      text: marker,
      limit: 100,
      signal: signal()
    })
    assert.equal(remaining.kind, 'available')
    assert.equal(remaining.records.length, 0)
    checks.ownedRecordsDeletedAndNotRecalled = true
    cleanupStage = 'atomic-query'
    const atomic = await raw('query', { limit: 100 }, 'atomic')
    cleanupStage = 'atomic-shape'
    atomicSummary = {
      total: Number.isSafeInteger(atomic.total) ? atomic.total : null,
      returned: Array.isArray(atomic.items) ? atomic.items.length : null,
      scopeFieldsPresent:
        Array.isArray(atomic.items) &&
        atomic.items.every((item) =>
          ['team_id', 'user_id', 'agent_id'].every((key) => typeof item[key] === 'string')
        )
    }
    assert.ok(Number.isSafeInteger(atomic.total) && atomic.total <= 100)
    assert.equal(atomic.items.length, atomic.total)
    cleanupStage = 'atomic-ownership'
    for (const item of atomic.items) {
      assert.equal(item.team_id, `${config.teamPrefix}${scope.projectId}`)
      assert.equal(item.user_id, scope.subject)
      assert.equal(item.agent_id, `project-assistant:${scope.projectId}`)
      assert.equal(typeof item.id, 'string')
    }
    if (atomic.items.length > 0) {
      cleanupStage = 'atomic-delete'
      const removed = await raw('delete', { ids: atomic.items.map((item) => item.id) }, 'atomic')
      assert.equal(removed.deleted_count, atomic.items.length)
    }
    cleanupStage = 'atomic-recheck'
    assert.equal((await raw('query', { limit: 100 }, 'atomic')).total, 0)
    checks.ownedAtomicRecordsAbsentAtCleanup = true
    cleanupStage = 'complete'
  } catch {
    checks.cleanupFailed = true
    failed = true
  }
}
const transportOnly = process.argv.includes('--transport-only')
process.stdout.write(
  JSON.stringify({
    status: failed ? 'failed' : transportOnly ? 'transport-verified' : 'not-executed',
    scope: 'P04 isolated MemoryCore transport',
    checks,
    cleanup: { stage: cleanupStage, testScope, atomicSummary },
    health: health
      ? { version: health.version, embeddingService: health.stores.embeddingService }
      : undefined,
    semanticRecall: {
      status: 'not-executed',
      reason:
        'This pinned adapter supports only verified L0 keyword retrieval; semantic provenance and embedding remain unverified'
    }
  }) + '\n'
)
process.exitCode = failed || !transportOnly ? 1 : 0
