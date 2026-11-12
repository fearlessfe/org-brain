import { createServer } from 'node:http'
import { getRequestListener } from '@hono/node-server'
import { createApp } from './app.js'
import { loadConfig } from './config.js'

export function startServer(config: ReturnType<typeof loadConfig>) {
  return createServer(getRequestListener(createApp().fetch)).listen(config.port, config.host)
}
