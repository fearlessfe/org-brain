import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnProcess } from '@orca/process-host'

const clientKeys = [
  'PROJECT_ASSISTANT_API_URL',
  'PROJECT_ASSISTANT_AUTH_URL',
  'PROJECT_ASSISTANT_AUTH_ANON_KEY',
  'PROJECT_ASSISTANT_AUTH_CALLBACK_URL',
  'PROJECT_ASSISTANT_REALTIME_URL',
  'PROJECT_ASSISTANT_ALLOW_DEVELOPMENT_LOOPBACK',
  'PROJECT_ASSISTANT_CLIENT_TIMEOUT_MS',
  'PROJECT_ASSISTANT_RELAY_URL'
]

export function clientEnvironment(configuration, inherited = process.env) {
  if (!configuration || typeof configuration !== 'object' || Array.isArray(configuration)) {
    throw new Error('Client configuration must be a JSON object.')
  }
  if (Object.keys(configuration).some((key) => !clientKeys.includes(key))) {
    throw new Error(
      'Client configuration contains non-client fields. Keep server secrets separate.'
    )
  }
  for (const key of clientKeys.slice(0, 4)) {
    if (typeof configuration[key] !== 'string' || !configuration[key].trim()) {
      throw new Error(`Client configuration is missing ${key}.`)
    }
  }
  if (Object.values(configuration).some((value) => typeof value !== 'string')) {
    throw new Error('Client configuration values must be strings.')
  }
  const clean = Object.fromEntries(
    Object.entries(inherited).filter(([key]) => !key.startsWith('PROJECT_ASSISTANT_'))
  )
  return { ...clean, ...configuration }
}

async function main() {
  const args = process.argv.slice(2).filter((arg) => arg !== '--')
  const configIndex = args.indexOf('--config')
  const configPath = args[configIndex + 1]
  if (configIndex === -1 || !configPath || configPath.startsWith('--')) {
    throw new Error('Usage: pnpm dev:project-assistant --config <client.json> [--check]')
  }
  const env = clientEnvironment(JSON.parse(await readFile(path.resolve(configPath), 'utf8')))
  for (const [name, url] of [
    ['Business API', `${env.PROJECT_ASSISTANT_API_URL}/healthz`],
    ['Account service', `${env.PROJECT_ASSISTANT_AUTH_URL}/settings`]
  ]) {
    let response
    try {
      response = await fetch(url, {
        headers: { apikey: env.PROJECT_ASSISTANT_AUTH_ANON_KEY },
        redirect: 'error',
        signal: AbortSignal.timeout(10_000)
      })
    } catch {
      throw new Error(
        `${name} is unreachable. Start the development services and SSH tunnel first.`
      )
    }
    await response.body?.cancel()
    if (!response.ok) {
      throw new Error(`${name} is not ready (HTTP ${response.status}).`)
    }
    console.log(`${name}: reachable`)
  }
  if (args.includes('--check')) {
    return
  }
  const profileKey = createHash('sha256')
    .update(path.resolve(configPath))
    .digest('hex')
    .slice(0, 12)
  env.ORCA_DEV_USER_DATA_PATH ??= path.join(homedir(), '.orca', 'project-assistant', profileKey)
  env.ORCA_DEV_INSTANCE_KEY ??= env.ORCA_DEV_USER_DATA_PATH
  env.ORCA_DEV_INSTANCE_LABEL ??= 'Project assistant'
  const root = fileURLToPath(new URL('../..', import.meta.url))
  const child = spawnProcess({ program: 'pnpm', args: ['dev'], cwd: root, env, stdio: 'inherit' })
  child.once('error', () => {
    console.error('Could not start the development client.')
    process.exitCode = 1
  })
  child.once('exit', (code) => {
    process.exitCode = code ?? 1
  })
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => child.kill(signal))
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  main().catch((error) => {
    console.error(
      error instanceof SyntaxError ? 'Invalid client configuration JSON.' : error.message
    )
    process.exitCode = 1
  })
}
