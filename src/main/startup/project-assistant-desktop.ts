import { cleanCloudServiceOrigin } from '../../shared/network/cloud-service-url'
import type { RelayAuthContext } from '../runtime/mobile-cloud-relay/authentication/relay-auth-identity'
import { app, ipcMain } from 'electron'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { isTrustedBrowserRenderer } from '../ipc/browser/browser-renderer-trust'
import { parseClientConfig } from '../project-assistant/client-config'
import { createProjectAssistantCredentialStore } from '../project-assistant/credential-store'
import { registerProjectAssistantIpc } from '../project-assistant/ipc-handlers'
import { createProjectAssistantClient } from '../project-assistant/project-assistant-client'
import { logStartupMilestone } from './diagnostics/startup-diagnostics'

const EnvironmentSchema = lazyZodSchema(() =>
  z.object({
    PROJECT_ASSISTANT_API_URL: z.string().min(1),
    PROJECT_ASSISTANT_AUTH_URL: z.string().min(1),
    PROJECT_ASSISTANT_REALTIME_URL: z.string().min(1).optional(),
    PROJECT_ASSISTANT_AUTH_ANON_KEY: z.string().min(1),
    PROJECT_ASSISTANT_AUTH_CALLBACK_URL: z.string().min(1),
    PROJECT_ASSISTANT_ALLOW_DEVELOPMENT_LOOPBACK: z.enum(['0', '1']).default('0'),
    PROJECT_ASSISTANT_CLIENT_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000)
  })
)

function loadDesktopConfiguration() {
  const parsed = EnvironmentSchema.safeParse(process.env)
  if (!parsed.success) {
    return null
  }
  const env = parsed.data
  try {
    return parseClientConfig({
      apiUrl: env.PROJECT_ASSISTANT_API_URL,
      authUrl: env.PROJECT_ASSISTANT_AUTH_URL,
      realtimeUrl: env.PROJECT_ASSISTANT_REALTIME_URL,
      anonKey: env.PROJECT_ASSISTANT_AUTH_ANON_KEY,
      callbackUrl: env.PROJECT_ASSISTANT_AUTH_CALLBACK_URL,
      allowDevelopmentLoopback: env.PROJECT_ASSISTANT_ALLOW_DEVELOPMENT_LOOPBACK === '1',
      timeoutMs: env.PROJECT_ASSISTANT_CLIENT_TIMEOUT_MS
    })
  } catch {
    return null
  }
}

let desktopConfiguration: ReturnType<typeof loadDesktopConfiguration> | undefined
function getDesktopConfiguration() {
  if (desktopConfiguration === undefined) {
    desktopConfiguration = loadDesktopConfiguration()
  }
  return desktopConfiguration
}
let client: ReturnType<typeof createProjectAssistantClient> | null = null
let pendingCallback: string | null = null
let registered = false
let credentialStore: ReturnType<typeof createProjectAssistantCredentialStore> | undefined

export async function flushProjectAssistantCredentials(): Promise<void> {
  await credentialStore?.flush()
}

function deliverCallback(url: string): void {
  if (!client) {
    pendingCallback = url
    return
  }
  void client.acceptAuthCallback(url).then(
    (result) => {
      logStartupMilestone('project-assistant-auth-callback', { result: result.kind })
    },
    () => {
      logStartupMilestone('project-assistant-auth-callback', { result: 'error' })
    }
  )
}

export function captureProjectAssistantAuthCallback(value: string): boolean {
  const configuration = getDesktopConfiguration()
  if (!configuration || value.length > 8192) {
    return false
  }
  try {
    const expected = new URL(configuration.callbackUrl)
    const candidate = new URL(value)
    if (
      candidate.protocol !== expected.protocol ||
      candidate.host !== expected.host ||
      candidate.pathname !== expected.pathname ||
      candidate.username ||
      candidate.password ||
      candidate.hash
    ) {
      return false
    }
    deliverCallback(value)
    return true
  } catch {
    return false
  }
}

export function captureProjectAssistantAuthArguments(argv: readonly string[]): boolean {
  return argv.some(captureProjectAssistantAuthCallback)
}

export function getWorkspaceRelayAccount() {
  const workspace = client
  const origin = cleanCloudServiceOrigin(process.env.PROJECT_ASSISTANT_RELAY_URL, false)
  if (!workspace || !origin) {
    return undefined
  }
  return {
    origin,
    subscribe: workspace.bridge.onSessionChanged,
    async readContext(): Promise<RelayAuthContext | null> {
      const session = await workspace.readRelaySession()
      return (
        session && {
          identity: { userId: session.subject, profileId: session.subject, organizationId: '' },
          accessToken: session.accessToken,
          relayEntitled: true
        }
      )
    }
  }
}

export function registerProjectAssistantDesktop(): void {
  if (registered) {
    return
  }
  registered = true
  const configuration = getDesktopConfiguration()
  if (configuration) {
    try {
      credentialStore = createProjectAssistantCredentialStore({
        userDataPath: app.getPath('userData'),
        serviceKey: configuration.serviceKey
      })
      client = createProjectAssistantClient({ config: configuration, credentialStore })
    } catch {
      logStartupMilestone('project-assistant-unavailable', { reason: 'initialization' })
    }
  }
  const disposeIpc = registerProjectAssistantIpc({
    ipcMain,
    client,
    authorizeSender: (event) =>
      event.senderFrame !== null &&
      event.senderFrame === event.sender.mainFrame &&
      isTrustedBrowserRenderer(event.sender)
  })
  if (pendingCallback && client) {
    const callback = pendingCallback
    pendingCallback = null
    deliverCallback(callback)
  }
  app.once('will-quit', () => {
    disposeIpc()
    client?.dispose()
    client = null
    pendingCallback = null
  })
}
