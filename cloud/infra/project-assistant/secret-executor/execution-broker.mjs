import { createServer } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { lstat, mkdir, open, readFile, readdir, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import {
  EXECUTOR_PROTOCOL,
  MAX_EXECUTION_BODY_BYTES,
  parseExecution
} from './execution-protocol.mjs'
import { isProjectSearch } from './gitlab-projects.mjs'
import { executeSandbox } from './docker-sandbox.mjs'

const statuses = new Set(['succeeded', 'failed', 'unavailable', 'unverifiable'])

export async function createExecutionBroker(configuration, { execute = executeSandbox } = {}) {
  await mkdir(configuration.ledger, { recursive: true, mode: 0o700 })
  const ledgerInfo = await lstat(configuration.ledger)
  if (
    !ledgerInfo.isDirectory() ||
    ledgerInfo.uid !== process.getuid() ||
    (ledgerInfo.mode & 0o077) !== 0
  ) {
    throw new Error('Isolated executor ledger permissions unavailable')
  }

  function authorized(request) {
    const supplied = Buffer.from(request.headers.authorization ?? '')
    const expected = Buffer.from('Bearer ' + configuration.key)
    return supplied.length === expected.length && timingSafeEqual(supplied, expected)
  }
  function receipt(response, status, code = 200, result) {
    if (response.destroyed || response.writableEnded) return
    response.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    response.end(JSON.stringify({ protocol: EXECUTOR_PROTOCOL, status, result }))
  }
  async function executionBody(request) {
    let bytes = 0
    const chunks = []
    for await (const chunk of request) {
      bytes += chunk.length
      if (bytes > MAX_EXECUTION_BODY_BYTES) throw new Error('Execution body too large')
      chunks.push(chunk)
    }
    const body = Buffer.concat(chunks)
    try {
      return parseExecution(JSON.parse(body.toString('utf8')))
    } finally {
      body.fill(0)
      for (const chunk of chunks) chunk.fill(0)
    }
  }
  async function reserveOperation(id) {
    const path = join(configuration.ledger, id.toLowerCase() + '.json')
    try {
      if ((await readdir(configuration.ledger)).length >= 50_000)
        return { path, status: 'unavailable' }
      const file = await open(path, 'wx', 0o600)
      try {
        await file.writeFile('{"status":"started"}\n')
        await file.sync()
      } finally {
        await file.close()
      }
      await syncLedgerDirectory()
      return { path, status: 'reserved' }
    } catch (error) {
      if (error?.code !== 'EEXIST') return { path, status: 'unavailable' }
      try {
        const saved = JSON.parse(await readFile(path, 'utf8'))
        return { path, status: statuses.has(saved.status) ? saved.status : 'unverifiable' }
      } catch {
        return { path, status: 'unverifiable' }
      }
    }
  }
  async function writeOperationReceipt(path, status) {
    const temporary = path + '.receipt'
    try {
      const file = await open(temporary, 'wx', 0o600)
      try {
        await file.writeFile(JSON.stringify({ status }) + '\n')
        await file.sync()
      } finally {
        await file.close()
      }
      await rename(temporary, path)
      await syncLedgerDirectory()
      return status
    } catch {
      return 'unverifiable'
    } finally {
      await unlink(temporary).catch(() => undefined)
    }
  }
  async function syncLedgerDirectory() {
    const directory = await open(configuration.ledger, 'r')
    try {
      await directory.sync()
    } finally {
      await directory.close()
    }
  }

  let active = 0
  async function handle(request, response) {
    if (!authorized(request)) {
      receipt(response, 'unavailable', 401)
      request.resume()
      return
    }
    if (request.method === 'GET' && request.url === '/health') {
      receipt(response, 'succeeded')
      return
    }
    if (
      request.method !== 'POST' ||
      (request.url !== '/execute' && request.url !== '/gitlab-projects') ||
      request.headers['content-type']?.split(';')[0] !== 'application/json'
    ) {
      receipt(response, 'unavailable', 400)
      request.resume()
      return
    }
    if (active >= 8 || Number(request.headers['content-length'] ?? 0) > MAX_EXECUTION_BODY_BYTES) {
      receipt(response, 'unavailable', 429)
      request.resume()
      return
    }
    const controller = new AbortController()
    response.once('close', () => {
      if (!response.writableEnded) controller.abort()
    })
    active++
    let execution
    try {
      execution = await executionBody(request)
      const projectSearch = request.url === '/gitlab-projects'
      if (projectSearch && !isProjectSearch(execution.command)) {
        receipt(response, 'unavailable', 400)
        return
      }
      const operation = await reserveOperation(execution.operationId)
      if (operation.status !== 'reserved') {
        receipt(response, operation.status)
        return
      }
      const result = await execute(execution, configuration, controller.signal, projectSearch)
      const status = await writeOperationReceipt(
        operation.path,
        typeof result === 'string' ? result : result.status
      )
      receipt(
        response,
        status,
        200,
        projectSearch && status === 'succeeded' ? result.result : undefined
      )
    } catch {
      receipt(response, 'unavailable', 400)
    } finally {
      execution?.bytes.fill(0)
      active--
    }
  }
  const pending = new Set()
  const server = createServer((request, response) => {
    const operation = handle(request, response).catch(() => receipt(response, 'unverifiable', 503))
    pending.add(operation)
    void operation.then(() => pending.delete(operation))
  })
  server.requestTimeout = 10_000
  server.headersTimeout = 5000
  return {
    server,
    async close() {
      const closed = new Promise((resolve) => server.close(resolve))
      server.closeAllConnections()
      await Promise.allSettled([...pending])
      await closed
    }
  }
}
