import { createServer } from 'node:http'
import { getRequestListener } from '@hono/node-server'
import { createApp } from './app.js'
import { loadConfig } from './config.js'
import { createSupabaseIdentityVerifier } from './identity/supabase-identity.js'
import { openRuntimeDatabase } from './postgres/runtime-database.js'
import { createProjectDomain } from './project-domain/project-domain.js'
import { fail } from './project-domain/domain-error.js'

export async function startServer(config: ReturnType<typeof loadConfig>) {
  const pool =
    config.backend.kind === 'enabled'
      ? await openRuntimeDatabase(config.backend.databaseUrl)
      : undefined
  try {
    const backend =
      pool && config.backend.kind === 'enabled'
        ? {
            verifier: createSupabaseIdentityVerifier(config.backend.identity),
            domain: createProjectDomain({
              pool,
              assertProjectCanArchive: async () => fail('unsupported-capability')
            })
          }
        : undefined
    const server = createServer(getRequestListener(createApp(backend).fetch))
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(config.port, config.host, () => {
        server.off('error', reject)
        resolve()
      })
    })
    let stopping: Promise<void> | undefined
    return {
      server,
      stop() {
        stopping ??= (async () => {
          const deadline = setTimeout(() => server.closeAllConnections(), 5000)
          deadline.unref()
          try {
            await new Promise<void>((resolve, reject) => {
              server.close((error) => (error ? reject(error) : resolve()))
            })
          } finally {
            clearTimeout(deadline)
            await pool?.end()
          }
        })()
        return stopping
      }
    }
  } catch (error) {
    await pool?.end()
    throw error
  }
}
