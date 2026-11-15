import { spawn } from 'node:child_process'

function command(args, input, signal, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn('docker', args, { shell: false, stdio: ['pipe', 'ignore', 'ignore'] })
    let stopped = false
    const stop = () => {
      stopped = true
      child.kill('SIGKILL')
    }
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
      resolve({ code, stopped })
    }
  })
}

export function sandboxCreateArguments({ name, image, network }) {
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
    image
  ]
}

export async function executeSandbox(execution, config, signal) {
  const name = 'orca-secret-' + execution.operationId.toLowerCase()
  if (signal.aborted) return 'unavailable'
  let status = 'unverifiable'
  try {
    const created = await command(
      sandboxCreateArguments({ name, image: config.image, network: config.network }),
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
      config.timeoutMs
    )
    status =
      ran.stopped || signal.aborted ? 'unverifiable' : ran.code === 0 ? 'succeeded' : 'failed'
  } catch {
    status = 'unverifiable'
  } finally {
    const removed = await command(['rm', '--force', name], undefined, undefined, 5000)
    if (removed.code !== 0) status = 'unverifiable'
  }
  return status
}
