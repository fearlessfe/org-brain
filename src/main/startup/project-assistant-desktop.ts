import { desktopFolderScope, ensureProjectFolder } from '../project-assistant/project-folder'
import { API_PREFIX } from '@orca-cloud/project-assistant-contract'
import { cleanCloudServiceOrigin } from '../../shared/network/cloud-service-url'
import type { LocalSyncBridge } from '../../shared/project-assistant-local-sync'
import type { RelayAuthContext } from '../runtime/mobile-cloud-relay/authentication/relay-auth-identity'
import { app, ipcMain } from 'electron'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { isTrustedBrowserRenderer } from '../ipc/browser/browser-renderer-trust'
import { parseClientConfig } from '../project-assistant/client-config'
import { createProjectAssistantCredentialStore } from '../project-assistant/credential-store'
import {
  createDesktopExecutionHost,
  type DesktopExecutionHost
} from '../project-assistant/desktop-execution-host'
import { createDesktopLocalDispatchExecutor } from '../project-assistant/desktop-local-dispatch-executor'
import {
  setDesktopWorkspaceDispatchTargetResolver,
  setDesktopWorkspaceExecutionHostResolver
} from '../project-assistant/desktop-execution-host-registry'
import { registerProjectAssistantIpc } from '../project-assistant/ipc-handlers'
import { createProjectAssistantClient } from '../project-assistant/project-assistant-client'
import {
  createOrcaStoreLocalProjectAdapter,
  createWorkspaceLocalProjectSync
} from '../project-assistant/workspace-local-project-sync'
import { logStartupMilestone } from './diagnostics/startup-diagnostics'
import { mainProcessState } from './main-process-state'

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
let executionHost: DesktopExecutionHost | null = null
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
  let localSync: LocalSyncBridge | null = null
  if (configuration) {
    try {
      const userDataPath = app.getPath('userData')
      credentialStore = createProjectAssistantCredentialStore({
        userDataPath,
        serviceKey: configuration.serviceKey
      })
      const apiOrigin = new URL(configuration.apiUrl).origin
      const preparedFolders = new Map<string, string>()
      async function prepareFolder(subject: string, projectId: string, projectName: string) {
        const scope = desktopFolderScope({ apiOrigin, subject })
        const key = `${scope}/${projectId}`
        if (preparedFolders.get(key) === projectName) {
          return
        }
        try {
          await ensureProjectFolder({ projectId, scope, projectName })
          preparedFolders.set(key, projectName)
        } catch {
          logStartupMilestone('project-folder-unavailable', { reason: 'filesystem' })
        }
      }
      client = createProjectAssistantClient({
        config: configuration,
        credentialStore,
        prepareFolder
      })
      const activeClient = client
      const localProjectSync = createWorkspaceLocalProjectSync({
        userDataPath,
        projectFolder: (account, projectId, projectName) =>
          ensureProjectFolder({ projectId, projectName, scope: desktopFolderScope(account) }),
        store: createOrcaStoreLocalProjectAdapter(() => mainProcessState.store),
        async getActiveAccount() {
          if (typeof activeClient.bridge.getSession !== 'function') {
            return null
          }
          const session = await activeClient.bridge.getSession({})
          return session.kind === 'ok' && session.value.kind === 'signed-in'
            ? { apiOrigin, subject: session.value.subject }
            : null
        }
      })
      const host = createDesktopExecutionHost({
        client: activeClient,
        apiOrigin,
        serviceKey: configuration.serviceKey,
        userDataPath,
        getReadyRepositories: (scope) => localProjectSync.getReadyRepositories(scope),
        localDispatchExecutor: createDesktopLocalDispatchExecutor(
          () => mainProcessState.core.runtime,
          `${configuration.apiUrl}${API_PREFIX}/execution-context/mcp`
        ),
        getDisabledTuiAgents: () => mainProcessState.store?.getSettings().disabledTuiAgents
      })
      executionHost = host
      setDesktopWorkspaceExecutionHostResolver(async (params) => {
        const result = await host.resolvePairingHost(params)
        if (result.status === 'ready' && params.projectName) {
          await prepareFolder(params.expectedSubject, params.projectId, params.projectName)
        }
        return result
      })
      setDesktopWorkspaceDispatchTargetResolver((params) =>
        host.resolvePairingDispatchTarget(params)
      )
      // Keep hosts for already-synced projects online with the sign-in, not only while their UI is open.
      const resumeSyncedHosts = () =>
        void localProjectSync
          .listSyncedProjectIds()
          .then((ids) => ids.forEach((id) => void host.ensureHostForProject(id)))
          .catch(() => {})
      resumeSyncedHosts()
      activeClient.bridge.onSessionChanged?.((session) => {
        if (session.kind === 'signed-in') {
          resumeSyncedHosts()
        }
      })
      localSync = {
        ...localProjectSync,
        async syncProject(arg) {
          const state = await localProjectSync.syncProject(arg)
          void host.ensureHostForProject(arg.cloudProjectId)
          host.notifyRepositoriesChanged(arg.cloudProjectId)
          return state
        },
        async linkExistingProject(arg) {
          const state = await localProjectSync.linkExistingProject(arg)
          host.notifyRepositoriesChanged(arg.cloudProjectId)
          return state
        },
        async bindRepository(arg) {
          const state = await localProjectSync.bindRepository(arg)
          host.notifyRepositoriesChanged(arg.cloudProjectId)
          return state
        },
        async unbindRepository(arg) {
          const state = await localProjectSync.unbindRepository(arg)
          host.notifyRepositoriesChanged(arg.cloudProjectId)
          return state
        },
        async confirmRepository(arg) {
          const state = await localProjectSync.confirmRepository(arg)
          host.notifyRepositoriesChanged(arg.cloudProjectId)
          return state
        },
        async trustRepositoryHooks(arg) {
          const state = await localProjectSync.trustRepositoryHooks(arg)
          host.notifyRepositoriesChanged(arg.cloudProjectId)
          return state
        },
        getHostStatus: ({ cloudProjectId }) => host.getHostStatus(cloudProjectId),
        resolveDispatchTarget: (arg) => host.resolveDispatchTarget(arg)
      }
    } catch {
      logStartupMilestone('project-assistant-unavailable', { reason: 'initialization' })
    }
  }
  const disposeIpc = registerProjectAssistantIpc({
    ipcMain,
    client,
    localSync,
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
    setDesktopWorkspaceExecutionHostResolver(null)
    setDesktopWorkspaceDispatchTargetResolver(null)
    executionHost?.dispose()
    executionHost = null
    disposeIpc()
    client?.dispose()
    client = null
    pendingCallback = null
  })
}
