import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { SubjectSchema } from '@orca-cloud/project-assistant-contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PAIRING_WORKSPACE_EXECUTION_HOST_METHOD,
  PairingWorkspaceExecutionHostParamsSchema,
  PairingWorkspaceExecutionHostResultSchema
} from '../../../../../shared/remote-runtime/pairing/workspace-execution-host-contract'
import type { PublicSession } from '../../../../project-assistant/client-protocol'
import { createDesktopExecutionHost } from '../../../../project-assistant/desktop-execution-host'
import { setDesktopWorkspaceExecutionHostResolver } from '../../../../project-assistant/desktop-execution-host-registry'
import type { RpcContext } from '../../core'
import { PAIRING_METHODS } from './pairing'

vi.mock('../../../../host/safe-storage-availability', () => ({
  guardedSafeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) =>
      Buffer.from(`enc:${Buffer.from(value, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (buffer: Buffer) => {
      const text = buffer.toString('utf8')
      if (!text.startsWith('enc:')) {
        throw new Error('corrupt ciphertext')
      }
      return Buffer.from(text.slice(4), 'base64').toString('utf8')
    }
  }
}))

vi.mock('../../../../../shared/shell/command-resolution/node-cli-command-async-resolution', () => ({
  resolveExecutableCommandAsync: vi.fn(async (cmd: string) =>
    cmd === 'codex' ? '/usr/local/bin/codex' : null
  )
}))

const method = PAIRING_METHODS.find(
  (entry) => entry.name === PAIRING_WORKSPACE_EXECUTION_HOST_METHOD
)!
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pairing.workspaceExecutionHost handler does not read RpcContext.
const ctx: RpcContext = {} as never
const SERVICE_KEY = 'a'.repeat(64)
const PROJECT_ID = '11111111-1111-4111-8111-111111111111'
const HOST_ID = '22222222-2222-4222-8222-222222222222'
const REPO_ID = '33333333-3333-4333-8333-333333333333'
const HOST_TOKEN = 'f'.repeat(64)
const API_ORIGIN = 'https://assistant.example.test'
const DESKTOP_SUBJECT = SubjectSchema.parse('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
const DESKTOP_EMAIL = 'alice-private@example.test'

describe('pairing.workspaceExecutionHost', () => {
  let tempDir: string
  let activeHost: ReturnType<typeof createDesktopExecutionHost> | null = null

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ job: null }), { status: 200 }))
    )
    tempDir = await mkdtemp(path.join(tmpdir(), 'orca-pairing-exec-host-'))
  })

  afterEach(async () => {
    activeHost?.dispose()
    activeHost = null
    setDesktopWorkspaceExecutionHostResolver(null)
    vi.unstubAllGlobals()
    vi.useRealTimers()
    await rm(tempDir, { recursive: true, force: true })
  })

  it('enforces desktop sign-in and (apiOrigin, subject) match without leaking desktop identity or credentials', async () => {
    let session: PublicSession = { kind: 'signed-out' }
    const listeners = new Set<(next: PublicSession) => void>()
    const client = {
      bridge: {
        getSession: vi.fn(async () => ({ kind: 'ok' as const, value: session })),
        onSessionChanged: vi.fn((listener: (next: PublicSession) => void) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        }),
        pairExecutionHost: vi.fn(async () => ({
          kind: 'ok' as const,
          value: {
            hostId: HOST_ID,
            token: HOST_TOKEN,
            endpoint: `${API_ORIGIN}/v1/execution-host`
          }
        }))
      }
    }
    let readyRepos = [{ cloudRepositoryId: REPO_ID, localPath: path.join(tempDir, 'repo') }]
    activeHost = createDesktopExecutionHost({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub implements only the bridge methods exercised by execution-host pairing.
      client: client as never,
      apiOrigin: API_ORIGIN,
      serviceKey: SERVICE_KEY,
      userDataPath: tempDir,
      getReadyRepositories: async () => readyRepos
    })
    const host = activeHost
    setDesktopWorkspaceExecutionHostResolver((params) => host.resolvePairingHost(params))

    const invoke = async (apiOrigin: string, expectedSubject: string) =>
      PairingWorkspaceExecutionHostResultSchema.parse(
        await method.handler(
          PairingWorkspaceExecutionHostParamsSchema.parse({
            apiOrigin,
            projectId: PROJECT_ID,
            expectedSubject
          }),
          ctx
        )
      )

    const signedOut = await invoke(API_ORIGIN, DESKTOP_SUBJECT)
    expect(signedOut).toEqual({ status: 'desktop-signed-out' })

    session = { kind: 'signed-in', subject: DESKTOP_SUBJECT, email: DESKTOP_EMAIL }
    for (const listener of listeners) {
      listener(session)
    }

    const wrongSubject = await invoke(API_ORIGIN, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')
    expect(wrongSubject).toEqual({ status: 'subject-mismatch' })
    expect(JSON.stringify(wrongSubject)).not.toContain(DESKTOP_SUBJECT)
    expect(JSON.stringify(wrongSubject)).not.toContain(DESKTOP_EMAIL)
    expect(JSON.stringify(wrongSubject)).not.toContain(HOST_TOKEN)

    const wrongOrigin = await invoke('https://other-cloud.example.test', DESKTOP_SUBJECT)
    expect(wrongOrigin).toEqual({ status: 'subject-mismatch' })
    expect(JSON.stringify(wrongOrigin)).not.toContain(API_ORIGIN)
    expect(JSON.stringify(wrongOrigin)).not.toContain(DESKTOP_SUBJECT)

    readyRepos = []
    const readyNoRepos = await invoke(API_ORIGIN, DESKTOP_SUBJECT)
    expect(readyNoRepos).toEqual({
      status: 'ready',
      hostId: HOST_ID,
      capabilities: {
        hostKind: 'desktop',
        dispatchProtocolV2: false,
        agents: [],
        readyRepositoryIds: []
      },
      readyRepositoryIds: []
    })

    readyRepos = [{ cloudRepositoryId: REPO_ID, localPath: path.join(tempDir, 'repo') }]
    const readyWithRepo = await invoke(`${API_ORIGIN}/`, DESKTOP_SUBJECT)
    expect(readyWithRepo).toEqual({
      status: 'ready',
      hostId: HOST_ID,
      capabilities: {
        hostKind: 'desktop',
        dispatchProtocolV2: false,
        agents: ['codex'],
        readyRepositoryIds: [REPO_ID]
      },
      readyRepositoryIds: [REPO_ID]
    })
    expect(JSON.stringify(readyWithRepo)).not.toContain(HOST_TOKEN)
    expect(JSON.stringify(readyWithRepo)).not.toContain(DESKTOP_EMAIL)
  })
})
