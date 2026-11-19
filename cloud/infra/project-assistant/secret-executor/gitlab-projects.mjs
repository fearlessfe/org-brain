import { parseExecution, MAX_EXECUTION_BODY_BYTES } from './execution-protocol.mjs'
import { pathToFileURL } from 'node:url'

export function isProjectSearch(command) {
  const [script, service, search, page] = command.argv
  return (
    command.program === '/usr/local/bin/node' &&
    command.delivery.kind === 'stdin' &&
    command.argv.length === 4 &&
    script === '/opt/orca/gitlab-projects.mjs' &&
    service === 'git.cowithai.com' &&
    search.length <= 160 &&
    /^[1-9]\d{0,5}$/.test(page)
  )
}

export async function searchProjects(execution, transport = fetch) {
  if (!isProjectSearch(execution.command)) throw new Error('Invalid GitLab search')
  const [, service, search, page] = execution.command.argv
  const url = new URL('/api/v4/projects', 'https://' + service)
  url.search = new URLSearchParams({
    search,
    page,
    per_page: '20',
    simple: 'true',
    order_by: 'id',
    sort: 'asc',
    search_namespaces: 'true'
  }).toString()
  const token = execution.bytes.toString('utf8').trim()
  if (!/^[!-~]+$/.test(token)) return { status: 'unauthorized' }
  let response
  try {
    response = await transport(url, {
      headers: { 'PRIVATE-TOKEN': token },
      signal: AbortSignal.timeout(12000),
      redirect: 'manual'
    })
  } catch {
    return { status: 'connection_failed' }
  }
  try {
    if (!response.ok) {
      const status = { 401: 'unauthorized', 403: 'forbidden', 429: 'rate_limited' }[response.status]
      return { status: status ?? 'service_error' }
    }
    const chunks = []
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.length
      if (size > 1024 * 1024) return { status: 'service_error' }
      chunks.push(chunk)
    }
    const rows = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!Array.isArray(rows) || rows.length > 20) return { status: 'service_error' }
    const projects = rows.map(({ name, path_with_namespace: path }) => {
      if (
        typeof name !== 'string' ||
        name.length === 0 ||
        name.length > 255 ||
        /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(name)
      )
        throw new Error('Invalid project name')
      if (
        typeof path !== 'string' ||
        path.length > 512 ||
        path.split('/').length < 2 ||
        !path
          .split('/')
          .every((part) => /^[a-z0-9_.-]+$/i.test(part) && part !== '..' && part !== '.')
      )
        throw new Error('Invalid project path')
      return { name, path, url: 'https://' + service + '/' + path }
    })
    const next = response.headers.get('x-next-page')
    return { status: 'listed', projects, more: next === null ? rows.length === 20 : Boolean(next) }
  } catch {
    return { status: 'service_error' }
  } finally {
    await response.body?.cancel().catch(() => undefined)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let execution
  try {
    const chunks = []
    let size = 0
    for await (const chunk of process.stdin) {
      size += chunk.length
      if (size > MAX_EXECUTION_BODY_BYTES) throw new Error('Oversized execution')
      chunks.push(chunk)
    }
    execution = parseExecution(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    process.stdout.write(JSON.stringify(await searchProjects(execution)))
  } catch {
    process.exitCode = 1
  } finally {
    execution?.bytes.fill(0)
  }
}
