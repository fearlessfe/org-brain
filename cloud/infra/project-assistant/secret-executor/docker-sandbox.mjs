import { spawn } from 'node:child_process'

function command(args, input, signal, timeoutMs, capture = false) {
  return new Promise((resolve) => {
    const child = spawn('docker', args, {
      shell: false,
      stdio: ['pipe', capture ? 'pipe' : 'ignore', 'ignore']
    })
    let stopped = false
    const stop = () => {
      stopped = true
      child.kill('SIGKILL')
    }
    let output = ''
    child.stdout?.setEncoding('utf8').on('data', (chunk) => {
      if (output.length + chunk.length > 65536) stop()
      else output += chunk
    })
    const timer = setTimeout(stop, timeoutMs)
    signal?.addEventListener('abort', stop, { once: true })
    if (signal?.aborted) stop()
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.once('error', () => finish(null))
    child.once('close', (code) => finish(code))
    let finished = false
    function finish(code) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', stop)
      resolve({ code, stopped, output })
    }
  })
}

export function sandboxCreateArguments({ name, image, network, projectSearch = false }) {
  return [
    'create',
    '--interactive',
    '--name',
    name,
    '--label',
    'orca.secret-executor=true',
    '--network',
    network,
    '--read-only',
    '--user',
    '65532:65532',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--pids-limit',
    '32',
    '--memory',
    '128m',
    '--memory-swap',
    '128m',
    '--cpus',
    '1',
    '--ulimit',
    'nofile=128:128',
    '--tmpfs',
    '/work:rw,noexec,nosuid,nodev,size=16777216,uid=65532,gid=65532',
    '--workdir',
    '/work',
    '--log-driver',
    'none',
    ...(projectSearch
      ? ['--entrypoint', '/usr/local/bin/node', image, '/opt/orca/gitlab-projects.mjs']
      : [image])
  ]
}

export async function executeSandbox(execution, config, signal, projectSearch = false) {
  const name = 'orca-secret-' + execution.operationId.toLowerCase()
  if (signal.aborted) return 'unavailable'
  let status = 'unverifiable'
  let result
  try {
    const created = await command(
      sandboxCreateArguments({ name, image: config.image, network: config.network, projectSearch }),
      undefined,
      signal,
      10_000
    )
    if (created.code !== 0 || created.stopped || signal.aborted) return 'unavailable'
    const payload = JSON.stringify({
      protocol: execution.protocol,
      operationId: execution.operationId,
      subject: execution.subject,
      credentialName: execution.credentialName,
      command: execution.command,
      valueBase64: execution.valueBase64
    })
    const ran = await command(
      ['start', '--attach', '--interactive', name],
      payload,
      signal,
      config.timeoutMs,
      projectSearch
    )
    status =
      ran.stopped || signal.aborted ? 'unverifiable' : ran.code === 0 ? 'succeeded' : 'failed'
    if (projectSearch && status === 'succeeded') result = JSON.parse(ran.output)
  } catch {
    status = 'unverifiable'
  } finally {
    const removed = await command(['rm', '--force', name], undefined, undefined, 5000)
    if (removed.code !== 0) status = 'unverifiable'
  }
  return result && status === 'succeeded' ? { status, result } : status
}
