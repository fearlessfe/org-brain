import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createExecutionBroker } from './execution-broker.mjs'
import { EXECUTOR_PROTOCOL, parseExecution } from './execution-protocol.mjs'
import { sandboxCreateArguments } from './docker-sandbox.mjs'

const canary = 'broker-canary-no-history-no-args-no-output'
const key = 'synthetic-broker-key-with-at-least-32-characters'
function body() {
  return {
    protocol: EXECUTOR_PROTOCOL,
    operationId: '10000000-0000-4000-8000-000000000001',
    subject: '20000000-0000-4000-8000-000000000002',
    credentialName: 'smtp-key',
    command: {
      program: '/usr/local/bin/node',
      argv: ['-e', 'process.exit(0)'],
      cwd: '/work',
      delivery: { kind: 'stdin' }
    },
    valueBase64: Buffer.from(canary).toString('base64')
  }
}
async function broker(ledger, execute) {
  const broker = await createExecutionBroker({ key, ledger }, { execute })
  const { server } = broker
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  return {
    url: `http://127.0.0.1:${address.port}/execute`,
    async close() {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    }
  }
}
function request(url, payload = body(), authorization = key, signal) {
  return fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${authorization}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal
  })
}

test('keeps secret values outside Docker arguments and refuses unsafe protocol shapes', () => {
  const args = sandboxCreateArguments({
    name: 'test-operation',
    image: 'sha256:' + 'a'.repeat(64),
    network: 'none'
  })
  assert.ok(args.includes('--read-only') && args.includes('no-new-privileges'))
  assert.ok(args.includes('65532:65532') && args.includes('none'))
  assert.ok(args.includes('--log-driver') && args.includes('--pids-limit'))
  assert.ok(!args.includes('--privileged') && !args.includes('--volume') && !args.includes('--env'))
  assert.ok(!args.join(' ').includes(canary))
  assert.throws(() => parseExecution({ ...body(), command: { ...body().command, cwd: '/' } }))
  assert.throws(() => parseExecution({ ...body(), image: 'attacker-image' }))
  assert.throws(() => parseExecution({ ...body(), valueBase64: '!!!' }))
  assert.throws(() =>
    parseExecution({
      ...body(),
      command: { ...body().command, delivery: { kind: 'env', name: 'BAD=NAME' } }
    })
  )
})

test('authenticates, returns status only and durably prevents replay across restarts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-secret-broker-'))
  let calls = 0
  const execute = async (execution) => {
    calls++
    assert.equal(execution.bytes.toString(), canary)
    return 'succeeded'
  }
  let instance = await broker(join(directory, 'ledger'), execute)
  try {
    assert.equal((await request(instance.url, body(), 'wrong')).status, 401)
    assert.equal(calls, 0)
    const receipt = await (await request(instance.url)).json()
    assert.deepEqual(receipt, { protocol: EXECUTOR_PROTOCOL, status: 'succeeded' })
    assert.ok(!JSON.stringify(receipt).includes(canary))
    assert.equal((await (await request(instance.url)).json()).status, 'succeeded')
    await instance.close()
    instance = await broker(join(directory, 'ledger'), execute)
    assert.equal((await (await request(instance.url)).json()).status, 'succeeded')
    assert.equal(calls, 1)
    const saved = await readFile(join(directory, 'ledger', body().operationId + '.json'), 'utf8')
    assert.equal(saved, '{"status":"succeeded"}\n')
  } finally {
    await instance.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('a process restart with a started operation never retries the command', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-secret-broker-'))
  let calls = 0
  const instance = await broker(directory, async () => {
    calls++
    return 'succeeded'
  })
  try {
    await writeFile(join(directory, body().operationId + '.json'), '{"status":"started"}\n', {
      mode: 0o600
    })
    const receipt = await (await request(instance.url)).json()
    assert.equal(receipt.status, 'unverifiable')
    assert.equal(calls, 0)
  } finally {
    await instance.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('client disconnection aborts the execution without returning process output', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-secret-broker-'))
  let started
  let cancelled
  const arrived = new Promise((resolve) => {
    started = resolve
  })
  const aborted = new Promise((resolve) => {
    cancelled = resolve
  })
  const instance = await broker(directory, async (_execution, _config, signal) => {
    started()
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
    cancelled()
    return 'unverifiable'
  })
  try {
    const controller = new AbortController()
    const result = request(instance.url, body(), key, controller.signal)
    await arrived
    controller.abort()
    await assert.rejects(result)
    await aborted
  } finally {
    await instance.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('only the fixed project reader can return a project page', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-project-reader-'))
  const result = { status: 'listed', projects: [], more: false }
  let calls = 0
  const instance = await broker(directory, async (_execution, _config, _signal, projectSearch) => {
    assert.equal(projectSearch, true)
    calls++
    return { status: 'succeeded', result }
  })
  try {
    const url = new URL('/gitlab-projects', instance.url)
    assert.equal((await request(url)).status, 400)
    const payload = body()
    payload.command.argv = ['/opt/orca/gitlab-projects.mjs', 'git.cowithai.com', 'orca', '1']
    assert.deepEqual((await (await request(url, payload)).json()).result, result)
    assert.equal((await (await request(url, payload)).json()).result, undefined)
    assert.equal(calls, 1)
  } finally {
    await instance.close()
    await rm(directory, { recursive: true, force: true })
  }
})
