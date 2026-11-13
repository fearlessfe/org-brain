import { createServer } from 'node:http'
import { getRequestListener } from '@hono/node-server'
import { createApp } from './app.js'
import { loadConfig } from './config.js'
import { openRuntimeDatabase } from './postgres/runtime-database.js'
import { createProjectAssistantBackend } from './backend.js'
import type { MemoryBackend } from './ports/memory.js'

export async function startServer(
  config: ReturnType<typeof loadConfig>,
  dependencies: {
    modelTransport?: typeof fetch
    publisherRequest?: typeof fetch
    memoryBackend?: MemoryBackend
    onWorkerFailure?: () => void
  } = {}
) {
  const pool =
    config.backend.kind === 'enabled'
      ? await openRuntimeDatabase(config.backend.databaseUrl)
      : undefined
  try {
    const backend =
      pool && config.backend.kind === 'enabled'
        ? createProjectAssistantBackend({ pool, config: config.backend, ...dependencies })
        : undefined
    const server = createServer(getRequestListener(createApp(backend).fetch))
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(config.port, config.host, () => {
        server.off('error', reject)
        resolve()
      })
    })
    const controller = new AbortController()
    let running: Promise<void>[] = []
    let stopping: Promise<void> | undefined
    const service = {
      server,
      stop() {
        stopping ??= (async () => {
          controller.abort()
          const deadline = setTimeout(() => server.closeAllConnections(), 5000)
          deadline.unref()
          try {
            await new Promise<void>((resolve, reject) =>
              server.close((error) => (error ? reject(error) : resolve()))
            )
          } finally {
            clearTimeout(deadline)
            await Promise.allSettled(running)
            await pool?.end()
          }
        })()
        return stopping
      }
    }
    running = (backend?.workers ?? []).map((worker) =>
      Promise.resolve()
        .then(async () => {
          await worker.run(controller.signal)
          if (!controller.signal.aborted) throw new Error('Background worker exited unexpectedly')
        })
        .catch(() => {
          if (controller.signal.aborted) return
          dependencies.onWorkerFailure?.()
          process.stderr.write(
            JSON.stringify({ event: 'project_assistant_worker_failed', worker: worker.name }) + '\n'
          )
          void service.stop().catch(() => {
            process.stderr.write('{"event":"project_assistant_shutdown_failed"}\n')
          })
        })
    )
    return service
  } catch (error) {
    await pool?.end()
    throw error
  }
}
