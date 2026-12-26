import { afterEach, describe, expect, it } from 'vitest'
import {
  WatchProjectSchema,
  type ProjectChange,
  type Result
} from '@orca-cloud/project-assistant-contract'
import { parseClientConfig } from './client-config'
import { json, memoryStore, stored, SUBJECT_A, SUBJECT_B, token } from './client-test-fixture'
import { createProjectAssistantClient } from './project-assistant-client'
import { PROJECT_ID, realtimeFixture } from './realtime-test-server'

const change = (sequence: number) => ({ projectId: PROJECT_ID, sequence, kind: 'context' as const })
const watchInput = () => WatchProjectSchema.parse({ projectId: PROJECT_ID, after: 0 })
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanups.splice(0)) {
    await close()
  }
})
async function fixture(input: Parameters<typeof realtimeFixture>[0]) {
  const value = await realtimeFixture(input)
  cleanups.push(value.close)
  return value
}

describe('project assistant private notifications', () => {
  it('joins a private channel through the bridge and replays persisted changes instead of trusting hints', async () => {
    let committed = 1
    const f = await fixture({
      read: (after, response) =>
        json(response, {
          items: Array.from({ length: committed - after }, (_, i) => change(after + i + 1)),
          hasMore: false
        })
    })
    const seen: Result<ProjectChange>[] = []
    const subscription = await f.client.bridge.watchProject(watchInput(), (event) =>
      seen.push(event)
    )
    expect(subscription.kind).toBe('ok')
    expect(f.joins).toMatchObject([
      { config: { private: true, postgres_changes: [] }, access_token: `access-${SUBJECT_A}` }
    ])
    expect(seen).toEqual([{ kind: 'ok', value: change(1) }])
    committed = 3
    f.hint(3)
    f.hint(1)
    f.hint(3)
    await expect.poll(() => seen.length).toBe(3)
    expect(seen).toEqual([1, 2, 3].map((n) => ({ kind: 'ok', value: change(n) })))
    expect(f.tokens.every((value) => value === `Bearer access-${SUBJECT_A}`)).toBe(true)
    if (subscription.kind === 'ok') {
      subscription.value.unsubscribe()
    }
  })

  it('keeps two independent account clients in sync and follows continuation pages', async () => {
    let committed = 0
    const f = await fixture({
      read: (after, response) =>
        json(response, {
          items: after < committed ? [change(after + 1)] : [],
          hasMore: after + 1 < committed
        })
    })
    const first: Result<ProjectChange>[] = []
    const second: Result<ProjectChange>[] = []
    const a = await f.watch(watchInput(), (event) => first.push(event))
    const b = await f.client.bridge.watchProject(watchInput(), (event) => second.push(event))
    committed = 3
    f.hint(3)
    await expect.poll(() => first.length).toBe(3)
    await expect.poll(() => second.length).toBe(3)
    expect(first).toEqual(second)
    expect(f.joins).toHaveLength(2)
    if (a.kind === 'ok') {
      a.value.unsubscribe()
    }
    if (b.kind === 'ok') {
      b.value.unsubscribe()
    }
  })

  it('recovers missed hints through polling and reconnects from the last delivered sequence', async () => {
    let committed = 0
    const f = await fixture({
      read: (after, response) =>
        json(response, {
          items: Array.from({ length: committed - after }, (_, i) => change(after + i + 1)),
          hasMore: false
        })
    })
    const seen: Result<ProjectChange>[] = []
    const subscription = await f.watch(watchInput(), (event) => seen.push(event))
    committed = 1
    await expect.poll(() => seen.length).toBe(1)
    f.disconnect()
    committed = 2
    await expect.poll(() => f.joins.length).toBe(2)
    await expect.poll(() => seen.length).toBe(2)
    expect(seen).toEqual([1, 2].map((n) => ({ kind: 'ok', value: change(n) })))
    expect(f.cursors).toContain(1)
    if (subscription.kind === 'ok') {
      subscription.value.unsubscribe()
    }
  })

  it.each(
    [
      [{ ...change(1), projectId: SUBJECT_B }],
      [change(2)],
      [change(1), change(1)],
      [change(2), change(1)]
    ].map((items) => ({ items }))
  )(
    'rejects invalid replay pages atomically without advancing the cursor: %j',
    async ({ items }) => {
      const f = await fixture({
        read: (_after, response) => json(response, { items, hasMore: false })
      })
      const seen: Result<ProjectChange>[] = []
      const result = await f.watch(watchInput(), (event) => seen.push(event))
      expect(result).toMatchObject({ kind: 'error', error: { code: 'cursor-expired' } })
      expect(seen).toEqual([])
      expect(f.cursors).toEqual([0])
    }
  )

  it('waits for a cold private channel before replaying changes', async () => {
    const f = await fixture({
      joinError: (attempt) =>
        attempt === 1
          ? 'MissingPartition: Realtime was unable to find the expected messages partition'
          : undefined,
      read: (_after, response) => json(response, { items: [change(1)], hasMore: false })
    })
    const seen: Result<ProjectChange>[] = []
    const result = await f.watch(watchInput(), (event) => seen.push(event))
    expect(result.kind).toBe('ok')
    if (result.kind === 'ok') {
      result.value.unsubscribe()
    }
    expect(f.joins).toHaveLength(2)
    expect(f.cursors).toEqual([0])
    expect(seen).toEqual([{ kind: 'ok', value: change(1) }])
  })

  it('keeps authenticated change replay when the gateway rejects the upgrade before joining', async () => {
    const f = await fixture({
      rejectUpgrade: true,
      read: (_after, response) => json(response, { items: [change(1)], hasMore: false })
    })
    const seen: Result<ProjectChange>[] = []
    const result = await f.watch(watchInput(), (event) => seen.push(event))
    if (result.kind === 'ok') {
      result.value.unsubscribe()
    }
    expect(result.kind).toBe('ok')
    expect(f.tokens).toEqual([`Bearer ${stored().accessToken}`])
    expect(seen).toEqual([{ kind: 'ok', value: change(1) }])
  })

  it('does not read project data when a private channel join is denied', async () => {
    const f = await fixture({
      joinError: () => 'Unauthorized: You do not have permissions to read from this Channel topic',
      read: (_after, response) => json(response, { items: [], hasMore: false })
    })
    expect(await f.watch(watchInput(), () => {})).toMatchObject({
      kind: 'error',
      error: { code: 'unauthenticated' }
    })
    expect(f.joins).toHaveLength(1)
    expect(f.cursors).toEqual([])
  })

  it('signs out when a live subscription receives an authentication rejection', async () => {
    let rejected = false
    const f = await fixture({
      read: (_after, response) =>
        rejected
          ? json(
              response,
              {
                error: {
                  code: 'unauthenticated',
                  message: 'Authentication required',
                  retryable: false
                }
              },
              401
            )
          : json(response, { items: [], hasMore: false })
    })
    const result = await f.client.bridge.watchProject(watchInput(), () => {})
    expect(result.kind).toBe('ok')
    const signedOut = new Promise<void>((resolve) => {
      f.client.bridge.onSessionChanged((session) => {
        if (session.kind === 'signed-out') {
          resolve()
        }
      })
    })
    rejected = true
    f.hint(1)
    await signedOut
    expect(await f.client.bridge.getSession({})).toEqual({
      kind: 'ok',
      value: { kind: 'signed-out' }
    })
  })

  it('keeps a refreshed credential when an earlier replay is rejected', async () => {
    let rejectReplay: (() => void) | undefined
    const f = await fixture({
      read: (_after, response) => {
        rejectReplay = () => json(response, {}, 401)
      }
    })
    const pending = f.watch(watchInput(), () => {})
    await expect.poll(() => Boolean(rejectReplay)).toBe(true)
    await f.owner.accept({ ...token(), access_token: 'renewed' }, f.owner.snapshot().generation)
    rejectReplay?.()
    expect(await pending).toMatchObject({ kind: 'error' })
    expect((await f.owner.peek())?.accessToken).toBe('renewed')
  })

  it('stops when fresh HTTP authorization detects revoked membership', async () => {
    let revoked = false
    const f = await fixture({
      read: (_after, response) =>
        revoked
          ? json(
              response,
              { error: { code: 'not-found', message: 'Resource not found', retryable: false } },
              404
            )
          : json(response, { items: [], hasMore: false })
    })
    const seen: Result<ProjectChange>[] = []
    const result = await f.watch(watchInput(), (event) => seen.push(event))
    expect(result.kind).toBe('ok')
    revoked = true
    f.hint(1)
    await expect.poll(() => seen.length).toBe(1)
    expect(seen[0]).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    const requests = f.cursors.length
    await expect.poll(() => f.activeSockets()).toBe(0)
    f.hint(2)
    expect(f.cursors).toHaveLength(requests)
  })

  it('drops a response that arrives after an account switch and closes the old subscription', async () => {
    let reply: (() => void) | undefined
    const f = await fixture({
      read: (_after, response) => {
        reply = () => json(response, { items: [change(1)], hasMore: false })
      }
    })
    const seen: Result<ProjectChange>[] = []
    const pending = f.watch(watchInput(), (event) => seen.push(event))
    await expect.poll(() => Boolean(reply)).toBe(true)
    const next = await f.owner.replace()
    await f.owner.accept(token(SUBJECT_B), next.generation)
    reply?.()
    expect(await pending).toMatchObject({ kind: 'error' })
    expect(seen).toEqual([])
  })

  it('sign-out cancels a live bridge subscription before accepting more hints', async () => {
    const f = await fixture({
      read: (_after, response) => json(response, { items: [], hasMore: false })
    })
    const seen: Result<ProjectChange>[] = []
    const result = await f.client.bridge.watchProject(watchInput(), (event) => seen.push(event))
    expect(result.kind).toBe('ok')
    expect(await f.client.bridge.signOut({})).toMatchObject({ kind: 'ok' })
    await expect.poll(() => f.activeSockets()).toBe(0)
    f.hint(1)
    expect(seen).toEqual([])
    expect(f.cursors).toEqual([0])
  })

  it('rejects a realtime endpoint on another origin', async () => {
    const f = await fixture({
      read: (_after, response) => json(response, { items: [], hasMore: false })
    })
    expect(() =>
      parseClientConfig({ ...f.config, realtimeUrl: 'https://other.test/realtime/v1' })
    ).toThrow('identity service origin')
  })

  it('degrades to HTTP change replay when realtimeUrl is omitted', async () => {
    const f = await fixture({
      read: (_after, response) => json(response, { items: [change(1)], hasMore: false })
    })
    const { realtimeUrl: _realtimeUrl, ...withoutRealtime } = f.config
    const pollingClient = createProjectAssistantClient({
      config: { ...withoutRealtime, allowDevelopmentLoopback: true },
      credentialStore: memoryStore(stored())
    })
    cleanups.push(async () => pollingClient.dispose())
    const seen: Result<ProjectChange>[] = []
    const subscription = await pollingClient.bridge.watchProject(watchInput(), (event) =>
      seen.push(event)
    )
    expect(subscription.kind).toBe('ok')
    expect(seen).toEqual([{ kind: 'ok', value: change(1) }])
    expect(f.joins).toEqual([])
    if (subscription.kind === 'ok') {
      subscription.value.unsubscribe()
    }
  })
})
