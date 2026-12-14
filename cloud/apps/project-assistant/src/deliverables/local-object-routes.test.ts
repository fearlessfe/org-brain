import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createLocalDeliverableObjectRoutes } from './local-object-routes.js'
import { createLocalDeliverableObjectStorage } from './local-object-storage.js'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('local deliverable objects', () => {
  it('verifies uploaded bytes and serves ranged previews', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'orca-deliverables-'))
    roots.push(root)
    const config = {
      kind: 'local' as const,
      root,
      publicUrl: 'http://127.0.0.1:4319',
      signingSecret: 'test-only-deliverable-object-signing-secret'
    }
    const storage = createLocalDeliverableObjectStorage(config)
    const app = createLocalDeliverableObjectRoutes(config)
    const content = Buffer.from('private project video bytes')
    const object = {
      objectKey: `projects/${randomUUID()}/revisions/${randomUUID()}`,
      mediaType: 'video/mp4',
      byteSize: content.length,
      sha256: createHash('sha256').update(content).digest('hex')
    }
    const upload = storage.createUpload(object)
    const uploadUrl = new URL(upload.url)
    const uploaded = await app.request(`${uploadUrl.pathname}${uploadUrl.search}`, {
      method: 'PUT',
      headers: upload.headers,
      body: content
    })
    expect(uploaded.status).toBe(200)
    await expect(storage.inspect(object)).resolves.toEqual({ byteSize: content.length })

    const download = storage.createDownload(object)
    const downloadUrl = new URL(download.url)
    const ranged = await app.request(`${downloadUrl.pathname}${downloadUrl.search}`, {
      headers: { range: 'bytes=7-13' }
    })
    expect(ranged.status).toBe(206)
    expect(ranged.headers.get('content-range')).toBe(`bytes 7-13/${content.length}`)
    expect(Buffer.from(await ranged.arrayBuffer())).toEqual(content.subarray(7, 14))

    const badDownload = storage.createDownload(object)
    const badUrl = new URL(badDownload.url)
    const denied = await app.request(`${badUrl.pathname}${badUrl.search}x`)
    expect(denied.status).toBe(403)
  })
})
