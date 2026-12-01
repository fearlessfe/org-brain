import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { getRequestListener } from '@hono/node-server'
import { createApp } from './app.js'
import { loadConfig } from './config.js'
import { openRuntimeDatabase } from './postgres/runtime-database.js'
import { createProjectAssistantBackend } from './backend.js'

export async function startServer(
  config: ReturnType<typeof loadConfig>,
  dependencies: {
    modelTransport?: typeof fetch
    publisherRequest?: typeof fetch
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
    const signal = controller.signal
    running = (backend?.workers ?? []).map(async (worker) => {
      let retryMs = 1000
      while (!signal.aborted) {
        const started = Date.now()
        try {
          await worker.run(signal)
        } catch {
          // Both an exception and an unexpected return require restarting this worker.
        }
        if (signal.aborted) return
        if (Date.now() - started >= 60_000) retryMs = 1000
        dependencies.onWorkerFailure?.()
        process.stderr.write(
          JSON.stringify({
            event: 'project_assistant_worker_failed',
            worker: worker.name,
            retryMs
          }) + '\n'
        )
        await delay(retryMs, undefined, { signal }).catch(() => {})
        retryMs = Math.min(30_000, retryMs * 2)
      }
    })
    return service
  } catch (error) {
    await pool?.end()
    throw error
  }
}
