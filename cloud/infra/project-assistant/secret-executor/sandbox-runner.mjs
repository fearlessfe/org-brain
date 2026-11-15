import { spawn } from 'node:child_process'
import { MAX_EXECUTION_BODY_BYTES, parseExecution } from './execution-protocol.mjs'

if (process.platform !== 'linux') process.exit(125)
let execution
try {
  let body = ''
  let size = 0
  for await (const chunk of process.stdin) {
    size += chunk.length
    if (size > MAX_EXECUTION_BODY_BYTES) throw new Error('Invalid execution body')
    body += chunk.toString('utf8')
  }
  execution = parseExecution(JSON.parse(body))
  const environment = { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/work', LANG: 'C.UTF-8' }
  if (execution.command.delivery.kind === 'env') {
    environment[execution.command.delivery.name] = execution.bytes.toString('utf8')
  }
  const status = await new Promise((resolve) => {
    const child = spawn(execution.command.program, execution.command.argv, {
      cwd: '/work',
      env: environment,
      shell: false,
      stdio: ['pipe', 'ignore', 'ignore']
    })
    child.stdin.on('error', () => {})
    const deadline = setTimeout(() => child.kill('SIGKILL'), 30_000)
    child.on('error', () => resolve(125))
    child.stdin.end(execution.command.delivery.kind === 'stdin' ? execution.bytes : undefined)
    child.once('close', (code) => {
      clearTimeout(deadline)
      resolve(code === 0 ? 0 : 1)
    })
  })
  process.exitCode = status
} catch {
  process.exitCode = 125
} finally {
  execution?.bytes.fill(0)
}
