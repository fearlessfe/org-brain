import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import {
  MEMORY_SOURCES_HEADER,
  RESPONSE_PARTS_HEADER,
  USER_REQUESTS_HEADER,
  DISCUSSION_MEMORY_CAPABILITY
} from '@orca-cloud/project-assistant-contract'
import { parseClientConfig } from './client-config'
import { createProjectAssistantClient } from './project-assistant-client'
import {
  fixture,
  json,
  memoryStore,
  requestJson,
  stored,
  token,
  SUBJECT_A,
  SUBJECT_B
} from './client-test-fixture'

const credentials = { email: 'p10@test.invalid', password: 'test-password' }
describe('project assistant identity client', () => {
  it('rejects arbitrary insecure URLs and permits explicit loopback development', () => {
    const base = {
      apiUrl: 'https://assistant.test',
      authUrl: 'https://assistant.test/auth/v1',
      anonKey: 'anon',
      callbackUrl: 'orca://project-assistant/auth-callback'
    }
    expect(parseClientConfig(parseClientConfig(base))).toEqual(parseClientConfig(base))
    expect(() => parseClientConfig({ ...base, serviceKey: 'a'.repeat(64) })).toThrow()
    for (const apiUrl of [
      'http://remote.test',
      'https://user:pass@assistant.test',
      'https://assistant.test/?secret=x',
      'file:///tmp/x'
    ]) {
      expect(() => parseClientConfig({ ...base, apiUrl })).toThrow()
    }
    expect(() => parseClientConfig({ ...base, apiUrl: 'http://localhost:4319' })).toThrow()
    expect(
      parseClientConfig({
        ...base,
        apiUrl: 'http://localhost:4319',
        allowDevelopmentLoopback: true
      }).apiUrl
    ).toBe('http://localhost:4319')
  })
  it('validates both boundaries, keeps tokens out of public sessions and preserves structured errors', async () => {
    const requests: string[] = []
    const { client } = await fixture(async (request, response) => {
      requests.push(request.url ?? '')
      if (request.url?.startsWith('/auth/v1/token')) {
        expect(request.headers[MEMORY_SOURCES_HEADER]).toBeUndefined()
        expect(request.headers[RESPONSE_PARTS_HEADER.toLowerCase()]).toBeUndefined()
        expect(request.headers[USER_REQUESTS_HEADER.toLowerCase()]).toBeUndefined()
        return json(response, token())
      }
      expect(request.headers[MEMORY_SOURCES_HEADER]).toBe(DISCUSSION_MEMORY_CAPABILITY)
      expect(request.headers[RESPONSE_PARTS_HEADER.toLowerCase()]).toBe('1')
      expect(request.headers[USER_REQUESTS_HEADER.toLowerCase()]).toBe('1')
      expect(request.headers.authorization).toBe(`Bearer access-${SUBJECT_A}`)
      const body = await requestJson(request)
      expect(body).toEqual({ limit: 50 })
      json(
        response,
        {
          error: {
            code: 'version-conflict',
            message: 'Changed',
            retryable: false,
            currentVersion: 7
          }
        },
        409
      )
    })
    const session = await client.bridge.signIn(credentials)
    expect(session).toEqual({
      kind: 'ok',
      value: { kind: 'signed-in', subject: SUBJECT_A, email: `${SUBJECT_A}@test.invalid` }
    })
    expect(JSON.stringify(session)).not.toMatch(/access|refresh|password/)
    expect(await client.bridge.listProjects({})).toMatchObject({
      kind: 'error',
      error: { code: 'version-conflict', currentVersion: 7 }
    })
    const result = await client.bridge.createProject(
      JSON.parse('{"name":"bad","url":"https://evil.invalid"}')
    )
    expect(result).toMatchObject({ kind: 'error', error: { code: 'invalid-input' } })
    expect(requests).toHaveLength(2)
  })
  it.each([403, 503, 'disconnect'] as const)(
    'keeps the current session after a workspace request fails with %s',
    async (status) => {
      const session = stored()
      const { client, store } = await fixture((request, response) => {
        if (status === 'disconnect') {
          request.socket.destroy()
        } else {
          json(response, {}, status)
        }
      }, memoryStore(session))
      expect(await client.bridge.listProjects({})).toMatchObject({ kind: 'error' })
      expect(await store.read()).toEqual(session)
      expect(await client.bridge.getSession({})).toMatchObject({ value: { kind: 'signed-in' } })
    }
  )
  it('coalesces refreshes and rotates the stored token before concurrent operations', async () => {
    let refreshes = 0
    let reads = 0
    const refreshStarted = Promise.withResolvers<void>()
    const releaseRefresh = Promise.withResolvers<void>()
    const { client, store } = await fixture(
      async (request, response) => {
        if (request.url?.includes('grant_type=refresh_token')) {
          refreshes++
          refreshStarted.resolve()
          await releaseRefresh.promise
          return json(response, {
            ...token(),
            access_token: 'rotated-access',
            refresh_token: 'rotated-refresh'
          })
        }
        reads++
        expect(request.headers.authorization).toBe('Bearer rotated-access')
        json(response, { items: [], nextCursor: null })
      },
      memoryStore(stored(SUBJECT_A, 1))
    )
    const first = client.bridge.listProjects({})
    await refreshStarted.promise
    const second = client.bridge.listProjects({})
    releaseRefresh.resolve()
    const results = await Promise.all([first, second])
    expect(results.map((result) => result.kind)).toEqual(['ok', 'ok'])
    expect(refreshes).toBe(1)
    expect(reads).toBe(2)
    expect((await store.read())?.refreshToken).toBe('rotated-refresh')
  })
  it('rejects a changed refresh subject', async () => {
    let refreshes = 0
    const { client, store } = await fixture(
      (_request, response) => {
        refreshes++
        json(response, token(SUBJECT_B))
      },
      memoryStore(stored(SUBJECT_A, 1))
    )
    expect(await client.bridge.listProjects({})).toMatchObject({
      kind: 'error',
      error: { code: 'unauthenticated' }
    })
    expect(await store.read()).toBeNull()
    expect(await client.bridge.getSession({})).toEqual({
      kind: 'ok',
      value: { kind: 'signed-out' }
    })
    expect(refreshes).toBe(1)
  })
  it('cancels old account requests before accepting a new account', async () => {
    const started = Promise.withResolvers<void>()
    const releaseResponse = Promise.withResolvers<void>()
    const { client } = await fixture(async (request, response) => {
      if (request.url?.includes('grant_type=password')) {
        return json(response, token(SUBJECT_B))
      }
      if (request.url === '/auth/v1/logout') {
        return json(response, {})
      }
      started.resolve()
      await releaseResponse.promise
      json(response, { items: [], nextCursor: null })
    }, memoryStore(stored()))
    const old = client.bridge.listProjects({})
    await started.promise
    const signedIn = await client.bridge.signIn(credentials)
    releaseResponse.resolve()
    expect(signedIn.kind).toBe('ok')
    expect((await old).kind).toBe('error')
    expect(await client.bridge.getSession({})).toMatchObject({
      kind: 'ok',
      value: { subject: SUBJECT_B }
    })
  })
  it('keeps sign-out local even if the remote logout fails', async () => {
    const { client, store } = await fixture(
      (_request, response) => json(response, {}, 503),
      memoryStore(stored())
    )
    expect((await client.bridge.signOut({})).kind).toBe('error')
    expect(await store.read()).toBeNull()
    expect(await client.bridge.getSession({})).toEqual({
      kind: 'ok',
      value: { kind: 'signed-out' }
    })
  })
  it('uses a single-use PKCE verifier after restart and rejects forged callback URLs', async () => {
    let challenge: unknown
    let exchanges = 0
    const { client, store, config } = await fixture(async (request, response) => {
      const body = await requestJson(request)
      if (request.url?.startsWith('/auth/v1/signup')) {
        challenge = body
        return json(response, token().user)
      }
      exchanges++
      expect(body).toEqual({ auth_code: 'approved', code_verifier: flow?.verifier })
      json(response, token())
    })
    expect(await client.bridge.signUp(credentials)).toEqual({
      kind: 'ok',
      value: { kind: 'confirmation-required' }
    })
    const flow = await store.readPendingAuth()
    expect(flow).not.toBeNull()
    expect(challenge).toMatchObject({
      code_challenge: createHash('sha256')
        .update(flow?.verifier ?? '')
        .digest('base64url'),
      code_challenge_method: 's256'
    })
    client.dispose()
    const restarted = createProjectAssistantClient({ config, credentialStore: store })
    const url = `orca://project-assistant/auth-callback?code=approved&state=${flow?.state}`
    expect(
      (await restarted.acceptAuthCallback(url.replace('project-assistant', 'evil'))).kind
    ).toBe('error')
    expect((await restarted.acceptAuthCallback(`${url}&state=duplicate`)).kind).toBe('error')
    expect((await restarted.acceptAuthCallback(url)).kind).toBe('ok')
    expect((await restarted.acceptAuthCallback(url)).kind).toBe('error')
    expect(await store.readPendingAuth()).toBeNull()
    expect(exchanges).toBe(1)
    restarted.dispose()
  })
  it('rejects unexpected domain output and service redirects', async () => {
    let requests = 0
    const { client } = await fixture((_request, response) => {
      requests++
      if (requests === 1) {
        return json(response, { items: [], nextCursor: null, access_token: 'secret' })
      }
      response.writeHead(302, { Location: 'https://evil.invalid' })
      response.end()
    }, memoryStore(stored()))
    expect((await client.bridge.listProjects({})).kind).toBe('error')
    expect((await client.bridge.listProjects({})).kind).toBe('error')
  })
  it('does not let a late logout response overwrite a newer login', async () => {
    const started = Promise.withResolvers<void>()
    const releaseResponse = Promise.withResolvers<void>()
    const { client } = await fixture(async (request, response) => {
      if (request.url === '/auth/v1/logout') {
        started.resolve()
        await releaseResponse.promise
        return json(response, {})
      }
      json(response, token(SUBJECT_B))
    }, memoryStore(stored()))
    const oldLogout = client.bridge.signOut({})
    await started.promise
    const signedIn = await client.bridge.signIn(credentials)
    releaseResponse.resolve()
    expect(signedIn.kind).toBe('ok')
    expect(await oldLogout).toMatchObject({ kind: 'error', error: { code: 'cancelled' } })
    expect(await client.bridge.getSession({})).toMatchObject({
      kind: 'ok',
      value: { subject: SUBJECT_B }
    })
  })
  it('retains the refresh token across transport failures and persists its replacement on recovery', async () => {
    const original = stored(SUBJECT_A, 1)
    let attempts = 0
    const { client, store } = await fixture(async (request, response) => {
      if (request.url?.includes('grant_type=refresh_token')) {
        expect(await requestJson(request)).toEqual({ refresh_token: original.refreshToken })
        attempts++
        if (attempts === 1) {
          request.socket.destroy()
          return
        }
        if (attempts === 2) {
          return json(response, {}, 503)
        }
        return json(response, { ...token(), refresh_token: 'recovered-refresh' })
      }
      return json(response, { items: [], nextCursor: null })
    }, memoryStore(original))
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await client.bridge.listProjects({})).kind).toBe('error')
      expect(await store.read()).toEqual(original)
    }
    expect((await client.bridge.listProjects({})).kind).toBe('ok')
    expect((await store.read())?.refreshToken).toBe('recovered-refresh')
    expect(attempts).toBe(3)
  })
})
