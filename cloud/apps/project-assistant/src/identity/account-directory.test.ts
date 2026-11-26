import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { getRequestListener } from '@hono/node-server'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createAccountDirectory } from './account-directory.js'

describe('trusted account directory', () => {
  let server: ReturnType<typeof createServer>
  let directory: ReturnType<typeof createAccountDirectory>
  let body: unknown
  let status: 200 | 404 | 503
  let requests = 0
  const subject = randomUUID()
  const signal = () => new AbortController().signal
  beforeAll(async () => {
    const remote = new Hono()
    remote.get('/auth/v1/admin/users', (c) => {
      expect(c.req.query('filter')).toBe('member@example.test')
      return c.json(body, status)
    })
    remote.get('/auth/v1/admin/users/:id', (c) => {
      requests++
      expect(c.req.param('id')).toBe(subject)
      return c.json(body, status)
    })
    server = createServer(getRequestListener(remote.fetch))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing account fixture listener')
    directory = createAccountDirectory({
      url: `http://127.0.0.1:${address.port}/auth/v1/`,
      apiKey: 'fixture-directory-service-role-secret-12345'
    })
  })
  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    )
  })

  it('uses verified subject and returns bounded display names and observation timestamps', async () => {
    body = { id: subject, user_metadata: { display_name: 'X'.repeat(300), full_name: 'Fallback' } }
    status = 200
    const result = await directory.get(subject, signal())
    expect(result).toMatchObject({ displayName: 'X'.repeat(200), status: 'active' })
    expect(Number.isFinite(Date.parse(result.checkedAt))).toBe(true)
    body = { id: subject, user_metadata: { full_name: 'Fallback' } }
    expect(await directory.get(subject, signal())).toMatchObject({
      displayName: 'Fallback',
      status: 'active'
    })
    body = { id: subject }
    expect(await directory.get(subject, signal())).toMatchObject({ displayName: `Orca ${subject}` })
  })

  it('grants only the exact verified active email among directory search matches', async () => {
    status = 200
    const target = {
      id: subject,
      email: 'Member@example.test',
      email_confirmed_at: '2026-01-02T00:00:00Z'
    }
    const nearMatches = [
      { ...target, id: randomUUID(), email: 'other-member@example.test' },
      { ...target, id: randomUUID(), email_confirmed_at: null },
      { ...target, id: randomUUID(), banned_until: '2099-01-01T00:00:00Z' }
    ]
    body = { users: nearMatches }
    expect(await directory.findByEmail('member@example.test')).toBeUndefined()
    body = { users: [...nearMatches, target] }
    expect(await directory.findByEmail('member@example.test')).toBe(subject)
  })

  it('distinguishes a current ban or deleted account from an expired ban', async () => {
    status = 200
    body = { id: subject, banned_until: '2099-01-01T00:00:00Z' }
    expect(await directory.get(subject, signal())).toMatchObject({ status: 'inactive' })
    body = { id: subject, banned_until: '2000-01-01T00:00:00Z' }
    expect(await directory.get(subject, signal())).toMatchObject({ status: 'active' })
    body = { id: subject, deleted_at: '2020-01-01T00:00:00Z' }
    expect(await directory.get(subject, signal())).toMatchObject({ status: 'inactive' })
    status = 404
    body = { error: 'missing user' }
    expect(await directory.get(subject, signal())).toMatchObject({ status: 'inactive' })
  })

  it('rejects malformed identities/status and outage rather than treating them as active', async () => {
    status = 200
    for (const invalid of [
      { id: randomUUID() },
      { id: 'invalid-id' },
      { id: subject, banned_until: 'not-a-date' },
      { id: subject, user_metadata: { display_name: 42 } }
    ]) {
      body = invalid
      await expect(directory.get(subject, signal())).rejects.toThrow()
    }
    status = 503
    body = { message: 'private upstream details' }
    await expect(directory.get(subject, signal())).rejects.toThrow('Account directory unavailable')
  })

  it('rejects invalid caller IDs before any network request and honors cancellation', async () => {
    const before = requests
    await expect(directory.get('../../another-user', signal())).rejects.toThrow()
    expect(requests).toBe(before)
    await expect(directory.get(subject, AbortSignal.abort())).rejects.toThrow()
  })
})
