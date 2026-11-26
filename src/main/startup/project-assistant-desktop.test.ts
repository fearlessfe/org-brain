import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listeners: new Map<string, () => void>(),
  getPath: vi.fn(() => 'test-user-data'),
  acceptAuthCallback: vi.fn(async (_url: string) => ({
    kind: 'ok',
    value: { kind: 'signed-out' }
  })),
  disposeClient: vi.fn(),
  createClient: vi.fn((_options: unknown) => {}),
  disposeIpc: vi.fn(),
  registerIpc: vi.fn((_options: unknown) => {}),
  credentialStore: vi.fn((_options: unknown) => ({})),
  diagnostics: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    getPath: mocks.getPath,
    once: (name: string, listener: () => void) => mocks.listeners.set(name, listener)
  },
  ipcMain: {}
}))
vi.mock('../project-assistant/credential-store', () => ({
  createProjectAssistantCredentialStore: mocks.credentialStore
}))
vi.mock('../project-assistant/project-assistant-client', () => ({
  createProjectAssistantClient: (options: unknown) => {
    mocks.createClient(options)
    return {
      bridge: {},
      acceptAuthCallback: mocks.acceptAuthCallback,
      dispose: mocks.disposeClient
    }
  }
}))
vi.mock('../project-assistant/ipc-handlers', () => ({
  registerProjectAssistantIpc: (options: unknown) => {
    mocks.registerIpc(options)
    return mocks.disposeIpc
  }
}))
vi.mock('./diagnostics/startup-diagnostics', () => ({ logStartupMilestone: mocks.diagnostics }))

const variables = [
  'PROJECT_ASSISTANT_API_URL',
  'PROJECT_ASSISTANT_AUTH_URL',
  'PROJECT_ASSISTANT_REALTIME_URL',
  'PROJECT_ASSISTANT_AUTH_ANON_KEY',
  'PROJECT_ASSISTANT_AUTH_CALLBACK_URL',
  'PROJECT_ASSISTANT_ALLOW_DEVELOPMENT_LOOPBACK',
  'PROJECT_ASSISTANT_CLIENT_TIMEOUT_MS'
]

function configure() {
  vi.stubEnv('PROJECT_ASSISTANT_API_URL', 'https://assistant.example.test')
  vi.stubEnv('PROJECT_ASSISTANT_AUTH_URL', 'https://auth.example.test/auth/v1')
  vi.stubEnv('PROJECT_ASSISTANT_AUTH_ANON_KEY', 'test-public-key')
  vi.stubEnv('PROJECT_ASSISTANT_AUTH_CALLBACK_URL', 'orca://project-assistant/auth')
}

describe('project assistant desktop startup', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.listeners.clear()
    for (const variable of variables) {
      vi.stubEnv(variable, undefined)
    }
  })
  afterEach(() => vi.unstubAllEnvs())

  it('registers the unavailable transport once without reading credentials when unconfigured', async () => {
    const desktop = await import('./project-assistant-desktop')
    desktop.registerProjectAssistantDesktop()
    desktop.registerProjectAssistantDesktop()
    expect(mocks.registerIpc).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ client: null })
    )
    expect(mocks.credentialStore).not.toHaveBeenCalled()
    expect(mocks.getPath).not.toHaveBeenCalled()
    expect(desktop.captureProjectAssistantAuthCallback('orca://project-assistant/auth')).toBe(false)
  })

  it('delivers a cold-start callback after initialization and disposes subscriptions on quit', async () => {
    configure()
    const desktop = await import('./project-assistant-desktop')
    const callback = 'orca://project-assistant/auth?code=test-code&state=test-state'
    expect(desktop.captureProjectAssistantAuthArguments(['orca', callback])).toBe(true)
    expect(mocks.acceptAuthCallback).not.toHaveBeenCalled()
    desktop.registerProjectAssistantDesktop()
    expect(mocks.acceptAuthCallback).toHaveBeenCalledExactlyOnceWith(callback)
    expect(mocks.credentialStore).toHaveBeenCalledWith({
      userDataPath: 'test-user-data',
      serviceKey: expect.any(String)
    })
    await Promise.resolve()
    expect(mocks.diagnostics).toHaveBeenCalledWith('project-assistant-auth-callback', {
      result: 'ok'
    })
    mocks.listeners.get('will-quit')?.()
    expect(mocks.disposeClient).toHaveBeenCalledOnce()
    expect(mocks.disposeIpc).toHaveBeenCalledOnce()
  })

  it('does not claim other deep links, credentials in URLs, fragments, or oversized input', async () => {
    configure()
    const desktop = await import('./project-assistant-desktop')
    desktop.registerProjectAssistantDesktop()
    for (const callback of [
      'orca://skills/shared',
      'https://project-assistant/auth?code=test',
      'orca://user:password@project-assistant/auth',
      'orca://project-assistant/auth#token=test',
      `orca://project-assistant/auth?code=${'a'.repeat(8192)}`
    ]) {
      expect(desktop.captureProjectAssistantAuthCallback(callback)).toBe(false)
    }
    expect(mocks.acceptAuthCallback).not.toHaveBeenCalled()
  })

  it('keeps the existing desktop available when assistant configuration is incomplete or invalid', async () => {
    for (const apiUrl of ['invalid-url', 'http://remote.example.test']) {
      vi.resetModules()
      configure()
      vi.stubEnv('PROJECT_ASSISTANT_API_URL', apiUrl)
      const desktop = await import('./project-assistant-desktop')
      expect(() => desktop.registerProjectAssistantDesktop()).not.toThrow()
      expect(mocks.registerIpc).toHaveBeenLastCalledWith(expect.objectContaining({ client: null }))
    }
    expect(mocks.credentialStore).not.toHaveBeenCalled()
  })

  it('passes the configured private notification endpoint to the desktop client', async () => {
    configure()
    vi.stubEnv('PROJECT_ASSISTANT_REALTIME_URL', 'https://auth.example.test/realtime/v1/')
    const desktop = await import('./project-assistant-desktop')
    desktop.registerProjectAssistantDesktop()
    expect(mocks.createClient).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        config: expect.objectContaining({
          realtimeUrl: 'https://auth.example.test/realtime/v1'
        })
      })
    )
  })

  it('rejects a notification endpoint outside the configured identity origin', async () => {
    configure()
    vi.stubEnv('PROJECT_ASSISTANT_REALTIME_URL', 'https://other.example.test/realtime/v1')
    const desktop = await import('./project-assistant-desktop')
    desktop.registerProjectAssistantDesktop()
    expect(mocks.createClient).not.toHaveBeenCalled()
    expect(mocks.credentialStore).not.toHaveBeenCalled()
    expect(mocks.registerIpc).toHaveBeenCalledWith(expect.objectContaining({ client: null }))
  })
})
