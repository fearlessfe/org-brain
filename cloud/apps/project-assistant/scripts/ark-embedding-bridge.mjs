import { timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'

export const arkModel = 'doubao-embedding-vision-251215'
export const arkDimensions = 1024
export const arkInstructions =
  'Represent the meaning of this project memory or question for semantic retrieval, preserving decisions, constraints and scope.'
const endpoint = 'https://ark.cn-beijing.volces.com/api/v3/embeddings/multimodal'
const textSchema = z.string().trim().min(1).max(8192)
const requestSchema = z
  .object({
    model: z.literal(arkModel),
    input: z.union([textSchema, z.array(textSchema).min(1).max(256)]),
    dimensions: z.literal(arkDimensions).optional(),
    encoding_format: z.literal('float').optional()
  })
  .strict()
const responseSchema = z.object({
  data: z.object({ embedding: z.array(z.number().finite()).length(arkDimensions) })
})
const keySchema = z.string().min(16).max(4096).regex(/^\S+$/)

class BridgeFailure extends Error {
  constructor(status, code) {
    super(code)
    this.status = status
    this.code = code
  }
}

export function createArkEmbedding({ apiKey, transport = fetch }) {
  if (!keySchema.safeParse(apiKey).success) throw new Error('Invalid Ark API key configuration')
  return async (candidate, signal) => {
    const parsed = requestSchema.safeParse(candidate)
    if (!parsed.success) throw new BridgeFailure(400, 'invalid_embedding_request')
    const texts = Array.isArray(parsed.data.input) ? parsed.data.input : [parsed.data.input]
    const controller = new AbortController()
    const combined = AbortSignal.any([signal, controller.signal])
    const data = []
    let cursor = 0
    async function worker() {
      while (cursor < texts.length) {
        combined.throwIfAborted()
        const index = cursor++
        const response = await transport(endpoint, {
          method: 'POST',
          redirect: 'error',
          signal: combined,
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: arkModel,
            dimensions: arkDimensions,
            encoding_format: 'float',
            instructions: arkInstructions,
            input: [{ type: 'text', text: texts[index] }]
          })
        })
        if (!response.ok) {
          await response.body?.cancel()
          throw new BridgeFailure(
            response.status === 429 ? 429 : 502,
            response.status === 429 ? 'embedding_rate_limited' : 'embedding_upstream_failed'
          )
        }
        const result = responseSchema.safeParse(await response.json())
        if (!result.success || !result.data.data.embedding.some((value) => value !== 0))
          throw new BridgeFailure(502, 'invalid_embedding_response')
        data[index] = { object: 'embedding', index, embedding: result.data.data.embedding }
      }
    }
    const workers = Array.from({ length: Math.min(4, texts.length) }, worker)
    try {
      await Promise.all(workers)
      return { object: 'list', model: arkModel, data }
    } catch (error) {
      controller.abort()
      await Promise.allSettled(workers)
      if (error instanceof BridgeFailure) throw error
      throw new BridgeFailure(signal.aborted ? 504 : 502, 'embedding_unavailable')
    }
  }
}

export function createArkEmbeddingServer({
  apiKey,
  bridgeKey,
  transport = fetch,
  timeoutMs = 55_000
}) {
  if (!keySchema.safeParse(bridgeKey).success || bridgeKey === apiKey)
    throw new Error('A separate bridge authentication key is required')
  const expected = Buffer.from(`Bearer ${bridgeKey}`)
  const embed = createArkEmbedding({ apiKey, transport })
  let active = 0
  const server = createServer(async (request, response) => {
    const send = (status, body) => {
      if (response.destroyed) return
      response.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store'
      })
      response.end(JSON.stringify(body))
    }
    const provided = Buffer.from(request.headers.authorization ?? '')
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      send(401, { error: { code: 'unauthorized' } })
      return
    }
    if (request.method !== 'POST' || request.url !== '/embeddings') {
      send(404, { error: { code: 'not_found' } })
      return
    }
    if (active >= 2) {
      send(429, { error: { code: 'embedding_busy' } })
      return
    }
    active++
    const controller = new AbortController()
    const timer = setTimeout(() => {
      controller.abort()
      if (!request.complete) request.destroy()
    }, timeoutMs)
    const disconnected = () => controller.abort()
    response.on('close', disconnected)
    try {
      const chunks = []
      let size = 0
      for await (const chunk of request) {
        size += chunk.length
        if (size > 8_500_000) throw new BridgeFailure(413, 'embedding_request_too_large')
        chunks.push(chunk)
      }
      let candidate
      try {
        candidate = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        throw new BridgeFailure(400, 'invalid_json')
      }
      send(200, await embed(candidate, controller.signal))
    } catch (error) {
      const failure =
        error instanceof BridgeFailure ? error : new BridgeFailure(502, 'embedding_unavailable')
      send(failure.status, { error: { code: failure.code } })
    } finally {
      clearTimeout(timer)
      response.off('close', disconnected)
      active--
    }
  })
  server.requestTimeout = timeoutMs
  server.headersTimeout = Math.min(timeoutMs, 10_000)
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const port = Number(process.env.ARK_EMBEDDING_BRIDGE_PORT ?? 18905)
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port')
    const server = createArkEmbeddingServer({
      apiKey: process.env.ARK_EMBEDDING_API_KEY,
      bridgeKey: process.env.ARK_EMBEDDING_BRIDGE_KEY
    })
    server.on('error', () => {
      process.stderr.write('Embedding bridge could not listen\n')
      process.exitCode = 1
    })
    server.listen(port, '127.0.0.1', () => {
      process.stdout.write(
        JSON.stringify({ event: 'listening', port, model: arkModel, dimensions: arkDimensions }) +
          '\n'
      )
    })
    const stop = () => {
      server.close()
      server.closeAllConnections()
    }
    process.once('SIGTERM', stop)
    process.once('SIGINT', stop)
  } catch {
    process.stderr.write('Invalid embedding bridge configuration\n')
    process.exitCode = 1
  }
}
