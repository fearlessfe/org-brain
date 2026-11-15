import assert from 'node:assert/strict'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { executeSandbox } from './docker-sandbox.mjs'
import { EXECUTOR_PROTOCOL, parseExecution } from './execution-protocol.mjs'

if (process.platform !== 'linux') throw new Error('Run on the isolated executor Linux Docker host')
const image = process.env.ORCA_SECRET_SANDBOX_IMAGE ?? ''
assert.match(image, /^sha256:[a-f0-9]{64}$/)
const network = process.env.ORCA_SECRET_SANDBOX_NETWORK ?? 'none'
const config = { image, network, timeoutMs: 30_000 }
const canary = randomBytes(32).toString('hex')
const digest = createHash('sha256').update(canary).digest('hex')
const run = promisify(execFile)

function execution(program, delivery = { kind: 'stdin' }) {
  return parseExecution({
    protocol: EXECUTOR_PROTOCOL,
    operationId: randomUUID(),
    subject: randomUUID(),
    credentialName: 'synthetic-runtime-check',
    command: {
      program: '/usr/local/bin/node',
      argv: ['-e', program.replace(/\r?\n/g, ' ')],
      cwd: '/work',
      delivery
    },
    valueBase64: Buffer.from(canary).toString('base64')
  })
}
function checker(delivery) {
  return `
const fs = require('node:fs'), crypto = require('node:crypto');
const verify = bytes => {
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== ${JSON.stringify(digest)}) process.exit(10);
  if (process.getuid() !== 65532 || process.cwd() !== '/work') process.exit(11);
  if (fs.existsSync('/var/run/docker.sock') || fs.existsSync('/app/.env')) process.exit(12);
  const status = fs.readFileSync('/proc/self/status', 'utf8');
  if (!/^CapEff:\\s+0+$/m.test(status) || !/^NoNewPrivs:\\s+1$/m.test(status)) process.exit(13);
  const allowed = new Set(['PATH', 'HOME', 'LANG', 'ORCA_TEST_VALUE']);
  if (Object.keys(process.env).some(key => !allowed.has(key))) process.exit(14);
  try { fs.writeFileSync('/outside-work', 'denied'); process.exit(15); } catch {}
  fs.writeFileSync('/work/check', 'private tmpfs');
  process.stdout.write(bytes); process.stderr.write(bytes);
};
${delivery === 'env' ? 'verify(Buffer.from(process.env.ORCA_TEST_VALUE));' : "const chunks=[];process.stdin.on('data',chunk=>chunks.push(chunk));process.stdin.on('end',()=>verify(Buffer.concat(chunks)));"}
`
}
async function removed(execution) {
  const result = await run(
    'docker',
    ['ps', '-aq', '--filter', 'name=^/orca-secret-' + execution.operationId + '$'],
    { timeout: 5000, maxBuffer: 4096 }
  )
  assert.equal(result.stdout.trim(), '')
  execution.bytes.fill(0)
}

for (const delivery of ['stdin', 'env']) {
  const input = execution(
    checker(delivery),
    delivery === 'env' ? { kind: 'env', name: 'ORCA_TEST_VALUE' } : { kind: 'stdin' }
  )
  assert.equal(await executeSandbox(input, config, new AbortController().signal), 'succeeded')
  await removed(input)
}
const timeout = execution('setTimeout(() => {}, 60000)')
assert.equal(
  await executeSandbox(timeout, { ...config, timeoutMs: 250 }, new AbortController().signal),
  'unverifiable'
)
await removed(timeout)

const controller = new AbortController()
const cancellable = execution('setTimeout(() => {}, 60000)')
const pending = executeSandbox(cancellable, config, controller.signal)
let inspected
for (let index = 0; index < 100; index++) {
  try {
    const response = await run('docker', ['inspect', 'orca-secret-' + cancellable.operationId], {
      timeout: 5000,
      maxBuffer: 64 * 1024
    })
    const data = JSON.parse(response.stdout)[0]
    if (data.State.Running) {
      inspected = data
      break
    }
  } catch {}
  await delay(100)
}
assert.ok(inspected, 'Synthetic sandbox did not start')
assert.ok(!JSON.stringify(inspected.Config.Env).includes(canary))
assert.equal(inspected.HostConfig.LogConfig.Type, 'none')
assert.equal(inspected.HostConfig.ReadonlyRootfs, true)
assert.equal(inspected.HostConfig.Privileged, false)
assert.ok(
  inspected.Mounts.every((mount) => mount.Type === 'tmpfs' && mount.Destination === '/work')
)
controller.abort()
assert.equal(await pending, 'unverifiable')
await removed(cancellable)

if (network !== 'none') {
  const host = process.env.ORCA_SECRET_PUBLIC_TEST_HOST
  assert.ok(host, 'Set the Docker host public IP for the network-denial check')
  const denial = execution(`
const net=require('node:net');
const targets=${JSON.stringify([
    ['169.254.169.254', 80],
    ['169.254.0.23', 80],
    ['172.30.251.1', 22],
    [host, 443]
  ])};
Promise.all(targets.map(([host,port])=>new Promise(resolve=>{
  const socket=net.connect({host,port});socket.setTimeout(1000);
  socket.on('connect',()=>{socket.destroy();resolve(false)});
  socket.on('error',()=>resolve(true));socket.on('timeout',()=>{socket.destroy();resolve(true)});
}))).then(results=>process.exit(results.every(Boolean)?0:20));
`)
  assert.equal(await executeSandbox(denial, config, new AbortController().signal), 'succeeded')
  await removed(denial)
  const publicRequest = execution(
    "fetch('https://example.com',{signal:AbortSignal.timeout(5000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
  )
  assert.equal(
    await executeSandbox(publicRequest, config, new AbortController().signal),
    'succeeded'
  )
  await removed(publicRequest)
}
console.log(
  'Real Docker checks passed: stdin/env delivery, user/capability/filesystem isolation, secret-free Config.Env, no host mounts, output suppression, timeout/cancellation cleanup' +
    (network === 'none'
      ? ', network disabled.'
      : ', private-host/metadata denial and public egress.')
)
