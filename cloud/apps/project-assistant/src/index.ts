import { loadConfig } from './config.js'
import { startServer } from './server.js'

try {
  const service = await startServer(loadConfig(), {
    onWorkerFailure: () => {
      process.exitCode = 1
    }
  })
  service.server.on('error', () => {
    process.stderr.write('{"event":"project_assistant_listen_failed"}\n')
    process.exitCode = 1
  })
  const stop = () => {
    void service.stop().catch(() => {
      process.stderr.write('{"event":"project_assistant_shutdown_failed"}\n')
      process.exitCode = 1
    })
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
} catch {
  process.stderr.write('{"event":"project_assistant_startup_failed"}\n')
  process.exitCode = 1
}
