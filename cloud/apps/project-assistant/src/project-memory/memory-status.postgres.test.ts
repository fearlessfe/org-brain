import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { MemoryIndexStatusSchema } from '@orca-cloud/project-assistant-contract'
import { createMemoryDatabase } from '../../test-support/project-memory-database.js'
import {
  contextIdentity as identity,
  contextOk as ok,
  otherContextIdentity as stranger
} from '../../test-support/project-context-database.js'
import { createContextDomain } from '../project-context/context-domain.js'
import { createContextRoutes } from '../http/context-routes.js'

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)('client memory status', () => {
  let db: Awaited<ReturnType<typeof createMemoryDatabase>>
  beforeAll(async () => {
    db = await createMemoryDatabase()
  })
  afterAll(async () => {
    await db?.close()
  })

  it('reports the shared canonical index to members after the source author leaves', async () => {
    const project = await db.project()
    await db.pool.query(
      "INSERT INTO project_assistant.project_members(project_id,subject,role) VALUES ($1,$2,'member')",
      [project.id, stranger.subject]
    )
    await db.update(project.id, 0)
    const domain = createContextDomain({ pool: db.applicationPool, memoryIndexEnabled: true })
    const status = () =>
      domain.getMemoryStatus({ identity: stranger, input: { projectId: project.id } })
    expect(ok(await status())).toMatchObject({ kind: 'pending', contextVersion: 1 })
    ok(
      await db.sync.syncProject({
        identity,
        projectId: project.id,
        signal: new AbortController().signal
      })
    )
    expect(ok(await status())).toEqual({
      kind: 'synced',
      contextVersion: 1,
      cleanup: { kind: 'clear-at-last-check' }
    })
    await db.pool.query(
      "UPDATE project_assistant.project_members SET status='revoked' WHERE project_id=$1 AND subject=$2",
      [project.id, identity.subject]
    )
    expect(ok(await status())).toMatchObject({ kind: 'synced', contextVersion: 1 })
    expect(
      await domain.getMemoryStatus({ identity, input: { projectId: project.id } })
    ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    await db.pool.query(
      "UPDATE project_assistant.project_members SET status='revoked' WHERE project_id=$1 AND subject=$2",
      [project.id, stranger.subject]
    )
    expect(await status()).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
  })

  it('reports saved-but-pending, synchronized, and unavailable without exposing another project', async () => {
    const { project } = await db.turn()
    await db.update(project.id, 0)
    const domain = createContextDomain({ pool: db.applicationPool, memoryIndexEnabled: true })
    const routes = createContextRoutes({
      domain,
      authBoundary: async (c, next) => {
        c.set('identity', identity)
        await next()
      }
    })
    async function read() {
      const response = await routes.request('/v1/project-assistant/operations/getMemoryStatus', {
        method: 'POST',
        body: JSON.stringify({ projectId: project.id }),
        headers: { 'content-type': 'application/json' }
      })
      expect(response.status).toBe(200)
      return MemoryIndexStatusSchema.parse(await response.json())
    }
    expect(await read()).toMatchObject({ kind: 'pending', contextVersion: 1 })
    ok(
      await db.sync.syncProject({
        identity,
        projectId: project.id,
        signal: new AbortController().signal
      })
    )
    expect(await read()).toEqual({
      kind: 'synced',
      contextVersion: 1,
      cleanup: { kind: 'clear-at-last-check' }
    })
    expect(
      await domain.getMemoryStatus({ identity: stranger, input: { projectId: project.id } })
    ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    expect(
      ok(await db.contextDomain.getMemoryStatus({ identity, input: { projectId: project.id } }))
    ).toMatchObject({ kind: 'degraded', reason: 'unsupported', contextVersion: 1 })
    const entry = ok(
      await db.contextDomain.getContext({ identity, input: { projectId: project.id } })
    ).entries[0]
    if (!entry) throw new Error('Missing saved context')
    await db.update(project.id, 1, [
      { kind: 'remove', entryId: entry.id, source: { kind: 'manual' } }
    ])
    expect(await read()).toMatchObject({ contextVersion: 2, cleanup: { kind: 'pending' } })
  })
})
