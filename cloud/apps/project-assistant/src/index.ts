import { loadConfig } from './config.js'
import { startServer } from './server.js'

try {
  const server = startServer(loadConfig())
  server.on('error', () => {
    process.stderr.write('{"event":"project_assistant_listen_failed"}\n')
    process.exitCode = 1
  })
  let stopping = false
  const stop = () => {
    if (stopping) return
    stopping = true
    const deadline = setTimeout(() => {
      server.closeAllConnections()
      process.exitCode = 1
    }, 5000)
    deadline.unref()
    server.close(() => clearTimeout(deadline))
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
} catch {
  process.stderr.write('{"event":"project_assistant_startup_failed"}\n')
  process.exitCode = 1
}
