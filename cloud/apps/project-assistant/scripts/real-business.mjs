import assert from 'node:assert/strict'
import { diagnosticModelTransport } from './real-model-diagnostics.mjs'
import {
  loadBusinessScenario,
  runBusinessScenario,
  saveBusinessArtifact
} from './real-business-scenario.mjs'
import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import { Pool } from 'pg'
import { API_PREFIX, OperationSchemas } from '@orca-cloud/project-assistant-contract'
import { startServer } from '../dist/server.js'
import { loadConfig } from '../dist/config.js'
import { applyMigrations } from '../dist/postgres/apply-migrations.js'
import { migrations } from '../dist/postgres/migrations.js'
import { createAuthTestClient } from './real-auth-client.mjs'

const required = [
  'PROJECT_ASSISTANT_TEST_DATABASE_URL',
  'PROJECT_ASSISTANT_AUTH_URL',
  'PROJECT_ASSISTANT_AUTH_ANON_KEY',
  'PROJECT_ASSISTANT_AUTH_SERVICE_ROLE_KEY',
  'PROJECT_ASSISTANT_AUTH_JWT_SECRET',
  'PROJECT_ASSISTANT_AUTH_ISSUER',
  'PROJECT_ASSISTANT_AUTH_MAILPIT_URL',
  'PROJECT_ASSISTANT_ANTHROPIC_API_KEY',
  'PROJECT_ASSISTANT_MODEL',
  'PROJECT_ASSISTANT_PORT',
  'PROJECT_ASSISTANT_TENCENT_CORE_URL',
  'PROJECT_ASSISTANT_TENCENT_PROXY_URL',
  'PROJECT_ASSISTANT_TENCENT_KNOWLEDGE_URL',
  'PROJECT_ASSISTANT_TENCENT_CORE_KEY',
  'PROJECT_ASSISTANT_TENCENT_ADMIN_USER_KEY',
  'PROJECT_ASSISTANT_TENCENT_KNOWLEDGE_KEY',
  'PROJECT_ASSISTANT_TENCENT_AUDIT_KEY',
  'PROJECT_ASSISTANT_TENCENT_IDENTITY_SEED',
  'PROJECT_ASSISTANT_TENCENT_SERVICE_ID'
]
const missing = required.filter((key) => !process.env[key])
if (missing.length || process.env.ORCA_BACKGROUND_LAUNCH !== '1') {
  console.log(JSON.stringify({ status: 'not-executed', missing, backgroundRequired: true }))
  process.exit(1)
}
const scenario = await loadBusinessScenario()
const control = new URL(process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)
assert.match(control.pathname, /^\/project_assistant_p02_[a-zA-Z0-9_]+$/)
assert(
  ['127.0.0.1', 'localhost', '[::1]'].includes(control.hostname),
  'isolated-loopback-database-required'
)
const id = randomUUID().replaceAll('-', '')
const databaseName = `project_assistant_p02_${id}`
const runtimeRole = `p02_runtime_${id}`
const runtimePassword = randomUUID()
const admin = new Pool({ connectionString: control.toString(), max: 1 })
const client = createAuthTestClient({
  authUrl: process.env.PROJECT_ASSISTANT_AUTH_URL,
  anonKey: process.env.PROJECT_ASSISTANT_AUTH_ANON_KEY,
  mailpitUrl: process.env.PROJECT_ASSISTANT_AUTH_MAILPIT_URL
})
const users = []
let database,
  service,
  databaseCreated = false,
  roleCreated = false
let step = 'database-setup'
const results = []
const requests = []
const record = (name, details = {}) => {
  results.push({ name, passed: true, ...details })
  console.log(JSON.stringify(results.at(-1)))
}
try {
  await admin.query(`CREATE DATABASE "${databaseName}"`)
  databaseCreated = true
  await admin.query(
    `CREATE ROLE "${runtimeRole}" LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${runtimePassword}'`
  )
  roleCreated = true
  const ownerUrl = new URL(control)
  ownerUrl.pathname = `/${databaseName}`
  database = new Pool({ connectionString: ownerUrl.toString(), max: 2 })
  await applyMigrations(database, migrations)
  await database.query(`GRANT USAGE ON SCHEMA project_assistant TO "${runtimeRole}";
    GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA project_assistant TO "${runtimeRole}";
    GRANT USAGE ON ALL SEQUENCES IN SCHEMA project_assistant TO "${runtimeRole}";
    GRANT SELECT ON public.project_assistant_migrations TO "${runtimeRole}"`)
  const runtimeUrl = new URL(ownerUrl)
  runtimeUrl.username = runtimeRole
  runtimeUrl.password = runtimePassword
  const env = { ...process.env, PROJECT_ASSISTANT_DATABASE_URL: runtimeUrl.toString() }
  for (const key of Object.keys(env))
    if (key.startsWith('PROJECT_ASSISTANT_REALTIME_')) delete env[key]
  async function boot() {
    service = await startServer(loadConfig(env), {
      modelTransport: diagnosticModelTransport({
        record: (event) => console.log(JSON.stringify(event)),
        transport: async (url, init) => {
          if (typeof init?.body === 'string') requests.push(JSON.parse(init.body))
          const requestNumber = requests.length
          const response = await fetch(url, init)
          if (
            scenario.artifacts &&
            response.ok &&
            requests[requestNumber - 1]?.stream !== true &&
            !new URL(String(url)).pathname.endsWith('/count_tokens')
          ) {
            const payload = await response.clone().json()
            await saveBusinessArtifact(
              scenario,
              `extraction-${requestNumber}.json`,
              JSON.stringify({ content: payload.content, stopReason: payload.stop_reason }, null, 2)
            )
          }
          return response
        }
      })
    })
    const address = service.server.address()
    assert(address && typeof address !== 'string')
    return `http://127.0.0.1:${address.port}`
  }
  let base = await boot()
  step = 'real-registration'
  const email = `p14-${id}@example.test`,
    password = randomUUID()
  console.log(JSON.stringify({ name: 'owned-test-scope', email, databaseName, runtimeRole }))
  const signup = await client.auth('/signup', { data: { email, password } })
  assert.equal(signup.status, 200)
  assert.equal(typeof signup.body.id, 'string')
  users.push(signup.body.id)
  const verified = await client.auth('/verify', {
    data: { type: 'signup', token_hash: await client.verificationToken(email, 'signup') }
  })
  assert.equal(verified.status, 200)
  const login = await client.auth('/token?grant_type=password', { data: { email, password } })
  assert.equal(login.status, 200)
  let token = login.body.access_token
  async function call(name, input) {
    const response = await fetch(`${base}${API_PREFIX}/operations/${name}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(15000)
    })
    assert.equal(response.status, 200, `operation-${name}-http-${response.status}`)
    return OperationSchemas[name].output.parse(await response.json())
  }
  async function turn(conversationId, text, mode) {
    const started = performance.now()
    const input = { conversationId, requestId: randomUUID(), text, mode }
    const submitted = await call('submitTurn', input)
    assert.equal((await call('submitTurn', input)).id, submitted.id)
    let deadline = Date.now() + 600000
    let retried = false
    while (Date.now() < deadline) {
      const current = await call('getTurn', { turnId: submitted.id })
      if (
        ['completed', 'failed', 'cancelled', 'interrupted'].includes(current.attempt.state.kind)
      ) {
        await saveBusinessArtifact(
          scenario,
          `turn-${current.id}-${current.attempt.number}.json`,
          JSON.stringify(current, null, 2)
        )
        await saveBusinessArtifact(
          scenario,
          `messages-${current.id}-${current.attempt.number}.json`,
          JSON.stringify(await call('listMessages', { conversationId, limit: 100 }), null, 2)
        )
        if (current.attempt.state.kind !== 'completed')
          console.log(
            JSON.stringify({
              name: 'turn-failure',
              state: current.attempt.state.kind,
              errorCode: current.attempt.state.error?.code
            })
          )
        if (
          current.attempt.state.kind === 'failed' &&
          current.attempt.state.error.code === 'model-failed' &&
          !retried &&
          process.env.PROJECT_ASSISTANT_REAL_BUSINESS_RETRY_ONCE === '1'
        ) {
          const retriedTurn = await call('retryTurn', {
            turnId: current.id,
            expectedAttemptId: current.attempt.id,
            requestId: randomUUID()
          })
          assert.equal(retriedTurn.id, submitted.id)
          assert.equal(retriedTurn.messageId, submitted.messageId)
          assert.equal(retriedTurn.attempt.number, current.attempt.number + 1)
          console.log(
            JSON.stringify({
              name: 'test-explicit-retry',
              priorFailure: 'model-failed',
              attempt: retriedTurn.attempt.number
            })
          )
          retried = true
          deadline = Date.now() + 600000
          continue
        }
        assert.equal(current.attempt.state.kind, 'completed', 'business-turn-completed')
        if (retried) record('explicit-retry-recovered-same-turn')
        record('business-turn-completed', {
          durationMs: Math.round(performance.now() - started),
          mode: mode.kind,
          attempt: current.attempt.number,
          usage: current.attempt.usage
        })
        return current
      }
      await setTimeout(500)
    }
    throw new Error('business-turn-timeout')
  }
  record('real-auth-and-business-server')
  const completed = []
  for (let repetition = 1; repetition <= scenario.definition.repetitions; repetition++) {
    step = `business-repetition-${repetition}`
    completed.push(
      await runBusinessScenario({
        scenario,
        repetition,
        call,
        turn,
        requests,
        record,
        restart: async () => {
          await service.stop()
          base = await boot()
        }
      })
    )
  }
  step = 'logout-relogin'
  assert.equal((await client.auth('/logout', { method: 'POST', token })).status, 204)
  const relogin = await client.auth('/token?grant_type=password', { data: { email, password } })
  assert.equal(relogin.status, 200)
  token = relogin.body.access_token
  for (const project of completed) {
    assert.deepEqual(await call('getContext', { projectId: project.projectId }), project.context)
    assert.deepEqual(
      await call('getPlanVersion', { planId: project.planId, version: 1 }),
      project.v1
    )
    assert.deepEqual(
      await call('getPlanVersion', { planId: project.planId, version: 2 }),
      project.v2
    )
  }
  record('logout-relogin-and-business-data-restored', { projects: completed.length })
} catch (error) {
  const reason =
    error instanceof Error && /^[a-z][a-z0-9-]{0,100}$/.test(error.message)
      ? error.message
      : 'request-or-assertion-failed'
  console.log(JSON.stringify({ status: 'failed', step, reason }))
  process.exitCode = 1
} finally {
  const cleanup = async (name, action) => {
    try {
      await action()
      record(name)
    } catch {
      console.log(JSON.stringify({ status: 'failed', step: name }))
      process.exitCode = 1
    }
  }
  await cleanup('service-stopped', async () => {
    await service?.stop()
  })
  await cleanup('private-model-requests-saved', () =>
    saveBusinessArtifact(scenario, 'model-requests.json', JSON.stringify(requests, null, 2))
  )
  await cleanup('database-pool-closed', async () => {
    await database?.end()
  })
  if (databaseCreated)
    await cleanup('isolated-database-deleted', () => admin.query(`DROP DATABASE "${databaseName}"`))
  if (roleCreated)
    await cleanup('isolated-role-deleted', () => admin.query(`DROP ROLE "${runtimeRole}"`))
  await admin.end()
  for (const user of users)
    await cleanup('test-user-deleted', async () => {
      const deleted = await client.auth(`/admin/users/${user}`, {
        method: 'DELETE',
        token: process.env.PROJECT_ASSISTANT_AUTH_SERVICE_ROLE_KEY
      })
      assert.equal(deleted.status, 200)
    })
  await cleanup('test-mail-deleted', () => client.cleanupMail())
}
console.log(
  JSON.stringify({
    status: process.exitCode ? 'failed' : 'passed',
    scenario: scenario.definition.id,
    repetitions: scenario.definition.repetitions,
    privateReviewArtifacts: scenario.artifacts !== null,
    scope:
      'Real Auth/model and isolated PostgreSQL HTTP business flow; document content requires separate review; no Electron, semantic memory or Realtime',
    results
  })
)
