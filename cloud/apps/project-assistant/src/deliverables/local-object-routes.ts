import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { API_PREFIX } from '@orca-cloud/project-assistant-contract'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { verifyLocalDeliverableObjectToken } from './local-object-token.js'
import {
  localDeliverableObjectPath,
  parseLocalDeliverableObjectReference,
  type LocalDeliverableStorageConfig
} from './local-object-storage.js'

export function createLocalDeliverableObjectRoutes(
  config: Pick<LocalDeliverableStorageConfig, 'root' | 'signingSecret'>
) {
  const app = new Hono()
  const route = `${API_PREFIX}/deliverable-objects/:reference`

  // Only signed object URLs are cross-origin. These requests carry no session credentials.
  app.use(
    route,
    cors({
      origin: '*',
      allowMethods: ['PUT', 'GET', 'HEAD'],
      allowHeaders: ['Content-Type', 'Range']
    })
  )
  app.put(route, async (c) => {
    const objectKey = parseLocalDeliverableObjectReference(c.req.param('reference'))
    const grant =
      objectKey &&
      verifyLocalDeliverableObjectToken(config.signingSecret, c.req.query('token') ?? '', {
        method: 'PUT',
        objectKey
      })
    if (!grant || c.req.header('content-type') !== grant.contentType || !c.req.raw.body) {
      return c.body(null, 403)
    }
    const declaredLength = Number(c.req.header('content-length'))
    if (Number.isFinite(declaredLength) && declaredLength !== grant.byteSize) {
      return c.body(null, 400)
    }
    const filePath = localDeliverableObjectPath(config.root, grant.objectKey)
    await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 })
    const temporaryPath = `${filePath}.${randomUUID()}.upload`
    const hash = createHash('sha256')
    let byteSize = 0
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        byteSize += chunk.length
        if (byteSize > grant.byteSize) {
          callback(new Error('Deliverable upload exceeds declared size'))
          return
        }
        hash.update(chunk)
        callback(null, chunk)
      }
    })
    try {
      await pipeline(
        Readable.fromWeb(c.req.raw.body as import('node:stream/web').ReadableStream),
        meter,
        createWriteStream(temporaryPath, { flags: 'wx', mode: 0o600 })
      )
      if (byteSize !== grant.byteSize || hash.digest('hex') !== grant.sha256) {
        return c.body(null, 400)
      }
      const existing = await stat(filePath).catch(() => null)
      if (existing) await rm(temporaryPath, { force: true })
      else await rename(temporaryPath, filePath)
      return c.body(null, 200)
    } catch {
      return c.body(null, 400)
    } finally {
      await rm(temporaryPath, { force: true }).catch(() => {})
    }
  })

  app.on(['GET', 'HEAD'], route, async (c) => {
    const objectKey = parseLocalDeliverableObjectReference(c.req.param('reference'))
    const grant =
      objectKey &&
      verifyLocalDeliverableObjectToken(config.signingSecret, c.req.query('token') ?? '', {
        method: 'GET',
        objectKey
      })
    if (!grant) return c.body(null, 403)
    const filePath = localDeliverableObjectPath(config.root, grant.objectKey)
    const info = await stat(filePath).catch(() => null)
    if (!info?.isFile() || info.size !== grant.byteSize) return c.body(null, 404)
    c.header('Content-Type', grant.contentType)
    c.header('Content-Length', String(info.size))
    c.header('Accept-Ranges', 'bytes')
    c.header('Cache-Control', 'private, no-store')
    c.header('X-Content-Type-Options', 'nosniff')
    let start = 0
    let end = info.size - 1
    const range = /^bytes=(\d*)-(\d*)$/.exec(c.req.header('range') ?? '')
    if (range) {
      start = range[1] ? Number(range[1]) : 0
      end = range[2] ? Number(range[2]) : info.size - 1
      if (!range[1] && range[2]) start = Math.max(0, info.size - Number(range[2]))
      if (start < 0 || end < start || start >= info.size) {
        c.header('Content-Range', `bytes */${info.size}`)
        return c.body(null, 416)
      }
      end = Math.min(end, info.size - 1)
      c.header('Content-Range', `bytes ${start}-${end}/${info.size}`)
      c.header('Content-Length', String(end - start + 1))
      c.status(206)
    }
    if (c.req.method === 'HEAD') return c.body(null)
    return c.body(Readable.toWeb(createReadStream(filePath, { start, end })) as ReadableStream)
  })
  return app
}
