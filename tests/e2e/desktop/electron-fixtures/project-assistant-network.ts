import type { TestInfo } from '@stablyai/playwright-test'
import { writeFile } from 'node:fs/promises'
import { startFreezableTcpProxy } from './freezable-tcp-proxy'
import { createRestartSession } from './orca-restart'
import { realAssistantEnvironment } from './project-assistant-real-environment'

async function proxyEndpoint(value: string | undefined) {
  const endpoint = new URL(value ?? '')
  if (
    endpoint.protocol !== 'http:' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)
  ) {
    throw new Error('Network fault checks require explicit loopback HTTP development services')
  }
  const proxy = await startFreezableTcpProxy(
    endpoint.hostname.replace(/^\[|\]$/g, ''),
    Number(endpoint.port || 80)
  )
  endpoint.hostname = '127.0.0.1'
  endpoint.port = String(proxy.port)
  return { proxy, url: endpoint.href }
}

export async function launchAssistantThroughNetworkProxy(info: TestInfo) {
  const auth = new URL(realAssistantEnvironment.PROJECT_ASSISTANT_AUTH_URL)
  const api = await proxyEndpoint(realAssistantEnvironment.PROJECT_ASSISTANT_API_URL)
  let realtime: Awaited<ReturnType<typeof proxyEndpoint>>
  try {
    realtime = await proxyEndpoint(realAssistantEnvironment.PROJECT_ASSISTANT_REALTIME_URL)
  } catch (error) {
    await api.proxy.close()
    throw error
  }
  const gateway = new URL(realtime.url)
  auth.hostname = gateway.hostname
  auth.port = gateway.port
  const session = createRestartSession(info, {
    ...realAssistantEnvironment,
    PROJECT_ASSISTANT_API_URL: api.url,
    PROJECT_ASSISTANT_AUTH_URL: auth.href,
    PROJECT_ASSISTANT_REALTIME_URL: realtime.url
  })
  try {
    const client = await session.launch()
    return {
      ...client,
      api: api.proxy,
      realtime: realtime.proxy,
      async dispose() {
        try {
          await session.dispose(client.app)
        } finally {
          await Promise.all([api.proxy.close(), realtime.proxy.close()])
          const path = info.outputPath('network-proxy-events.json')
          await writeFile(
            path,
            JSON.stringify({ api: api.proxy.events, realtime: realtime.proxy.events }, null, 2)
          )
          await info.attach('network-proxy-events', {
            path,
            contentType: 'application/json'
          })
        }
      }
    }
  } catch (error) {
    await Promise.all([api.proxy.close(), realtime.proxy.close(), session.dispose()])
    throw error
  }
}
