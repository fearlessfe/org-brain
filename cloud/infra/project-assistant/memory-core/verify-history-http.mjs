import assert from 'node:assert/strict'
const base = `http://127.0.0.1:${process.env.ORCA_HISTORY_PROOF_PORT ?? '18798'}`
const key = process.env.TDAI_GATEWAY_API_KEY
if (!key) throw new Error('Synthetic validation key is required')
const scope = {
  team_id: 'orca-history-http-proof',
  user_id: '11111111-1111-4111-8111-111111111111',
  agent_id: 'orca-history-http-proof'
}
async function call(path, body, credential = key) {
  const response = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: `Bearer ${credential}`,
      'x-tdai-service-id': 'history-proof',
      'content-type': 'application/json'
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const data = await response.json()
  return { status: response.status, body: data }
}
let ready = false
for (let i = 0; i < 60; i++) {
  try {
    if ((await fetch(base + '/health')).ok) {
      ready = true
      break
    }
  } catch {}
  await new Promise((resolve) => setTimeout(resolve, 500))
}
assert.ok(ready)
const capability = await call('/v3/internal/orca-history/capabilities')
assert.equal(capability.status, 200)
assert.equal(capability.body.data.isolation, 'separate-l0-store')
assert.equal((await call('/v3/internal/orca-history/capabilities', undefined, 'wrong')).status, 401)
const text = 'Earlier rationale used React because of existing components.'
const record = {
  format: 'orca-project-memory-v2',
  scope: { subject: scope.user_id, projectId: '22222222-2222-4222-8222-222222222222' },
  requestId: '33333333-3333-4333-8333-333333333333',
  generation: 0,
  record: {
    recordId: 'original',
    text,
    sources: [
      {
        kind: 'discussion',
        subject: scope.user_id,
        projectId: '22222222-2222-4222-8222-222222222222',
        contextVersion: 0,
        conversationId: '44444444-4444-4444-8444-444444444444',
        turnId: '55555555-5555-4555-8555-555555555555',
        attemptId: '66666666-6666-4666-8666-666666666666',
        messageId: '77777777-7777-4777-8777-777777777777',
        author: { kind: 'user', subject: scope.user_id },
        start: 0,
        end: text.length
      }
    ]
  }
}
const common = { ...scope, orca_history_v1: true, orca_semantic_v1: true }
const added = await call('/v3/internal/orca-history/add', {
  ...common,
  session_id: 'orca-memory:33333333-3333-4333-8333-333333333333:0',
  messages: [{ role: 'user', content: JSON.stringify(record) }]
})
assert.equal(added.body.code, 0)
const id = added.body.data.accepted_ids[0]
assert.equal(
  (await call('/v3/conversation/query', { ...scope, limit: 10, offset: 0 })).body.data.messages
    .length,
  0
)
assert.equal(
  (
    await call('/v3/conversation/search', {
      ...scope,
      orca_semantic_v1: true,
      query: 'React existing components',
      limit: 10
    })
  ).body.data.messages.length,
  0
)
assert.equal(
  (
    await call('/v3/internal/orca-history/search', {
      ...common,
      query: 'React existing components',
      limit: 10
    })
  ).body.data.messages[0].id,
  id
)
assert.equal(
  (await call('/v3/internal/orca-history/query', { ...common, limit: 10, offset: 0 })).body.data
    .messages[0].id,
  id
)
assert.equal(
  (
    await call('/v3/internal/orca-history/query', {
      ...scope,
      orca_semantic_v1: true,
      limit: 10,
      offset: 0
    })
  ).status,
  400
)
assert.equal(
  (
    await call('/v3/internal/orca-history/delete', {
      ...common,
      session_id: 'orca-memory:33333333-3333-4333-8333-333333333333:0',
      message_ids: [id]
    })
  ).body.data.deleted_count,
  1
)
assert.equal(
  (await call('/v3/internal/orca-history/query', { ...common, limit: 10, offset: 0 })).body.data
    .messages.length,
  0
)
console.log(
  JSON.stringify({
    kind: 'passed',
    checks: [
      'real-http-capability',
      'authentication',
      'verified-real-embedding-write',
      'legacy-query-empty',
      'legacy-search-empty',
      'history-semantic-hit',
      'history-query',
      'flag-required',
      'delete-and-confirm'
    ]
  })
)
