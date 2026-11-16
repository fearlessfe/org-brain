import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { inspectAcceptanceReadiness } from './acceptance-readiness.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'orca-acceptance-readiness-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return { root, env: { ORCA_BACKGROUND_LAUNCH: '1' }, electronSkills: [] }
}

test('reports missing real configuration without reading or exposing values', (t) => {
  const options = fixture(t)
  options.env.PROJECT_ASSISTANT_ANTHROPIC_API_KEY = 'private-value-not-for-output'
  const report = inspectAcceptanceReadiness({ ...options, target: 'model' })
  assert.equal(report.status, 'blocked')
  assert.equal(report.acceptance, 'not-executed')
  assert.deepEqual(report.checks[0].missing, ['PROJECT_ASSISTANT_MODEL'])
  assert.equal(JSON.stringify(report).includes('private-value-not-for-output'), false)
})

test('present model prerequisites never become a real acceptance result', (t) => {
  const options = fixture(t)
  for (const path of [
    'cloud/node_modules',
    'cloud/apps/project-assistant/scripts/real-model.mjs'
  ]) {
    mkdirSync(join(options.root, path), { recursive: true })
  }
  Object.assign(options.env, {
    PROJECT_ASSISTANT_ANTHROPIC_API_KEY: 'secret',
    PROJECT_ASSISTANT_MODEL: 'test-model'
  })
  const report = inspectAcceptanceReadiness({ ...options, target: 'model' })
  assert.equal(report.status, 'prerequisites-present')
  assert.equal(report.acceptance, 'not-executed')
  assert.equal(
    report.checks[0].next.command,
    'pnpm --filter @orca-cloud/project-assistant test:real-model'
  )
})

test('rejects business databases and credential-bearing malformed URLs without logging them', (t) => {
  const options = fixture(t)
  for (const value of [
    'postgres://user:private@host/business',
    'https://private.example/project_assistant_p02_safe',
    'postgres://private@'
  ]) {
    options.env.PROJECT_ASSISTANT_TEST_DATABASE_URL = value
    const report = inspectAcceptanceReadiness({ ...options, target: 'postgres' })
    assert.equal(report.status, 'blocked')
    assert.equal(report.checks[0].blockers.length, 1)
    assert.equal(JSON.stringify(report).includes('private'), false)
  }
  options.env.PROJECT_ASSISTANT_TEST_DATABASE_URL =
    'postgres://user:private@host/project_assistant_p02_safe'
  assert.deepEqual(
    inspectAcceptanceReadiness({ ...options, target: 'postgres' }).checks[0].blockers,
    []
  )
})

test('requires real official-stack acceptance rather than the retired keyword probe', (t) => {
  const report = inspectAcceptanceReadiness({ ...fixture(t), target: 'all' })
  const transport = report.checks.find((check) => check.target === 'official-memory')
  const semantic = report.checks.find((check) => check.target === 'semantic')
  assert.equal(transport.status, 'blocked')
  assert.equal(transport.next, undefined)
  assert.match(transport.blockers[0], /official Core\/Hub\/Proxy/)
  assert.equal(semantic.status, 'blocked')
  assert.match(semantic.blockers[0], /derived deletion\/rebuild and the complete failure matrix/)
})

test('keeps absent Electron skill and real Realtime verification visible', (t) => {
  const report = inspectAcceptanceReadiness(fixture(t))
  const electron = report.checks.find((check) => check.target === 'electron')
  assert.equal(electron.blockers.length, 2)
  assert.equal(report.checks.find((check) => check.target === 'realtime').status, 'blocked')
})

test('desktop command explicitly enables the existing real Auth test', (t) => {
  const report = inspectAcceptanceReadiness({ ...fixture(t), target: 'desktop-auth' })
  assert.equal(report.checks[0].next.environment.ORCA_REAL_PROJECT_ASSISTANT_AUTH_TEST, '1')
  assert.equal(report.checks[0].next.environment.ORCA_BACKGROUND_LAUNCH, '1')
})

test('requires background launch and rejects an unknown target', (t) => {
  const options = fixture(t)
  options.env = {}
  assert.match(
    inspectAcceptanceReadiness({ ...options, target: 'model' }).checks[0].blockers[0],
    /ORCA_BACKGROUND_LAUNCH/
  )
  const report = inspectAcceptanceReadiness({ ...options, target: 'typo' })
  assert.equal(report.status, 'invalid-target')
  assert.equal(report.acceptance, 'not-executed')
})
