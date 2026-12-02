import { loadConfig } from '../src/config.js'
import { startServer } from '../src/server.js'

// Run the real worker in a separate PID so the caller can crash it during publication.
const upstream = process.env.PROJECT_ASSISTANT_REALTIME_PUBLISH_URL
if (!upstream) throw new Error('Missing loopback model fixture')
const service = await startServer(
  { ...loadConfig(), port: 0 },
  {
    modelTransport: (input, init) => {
      const url = new URL(String(input))
      return fetch(
        url.hostname === 'model.fixture.invalid' ? new URL(url.pathname, upstream) : url,
        init
      )
    }
  }
)
const address = service.server.address()
if (!address || typeof address === 'string') throw new Error('Missing test server listener')
process.send?.(address.port)
