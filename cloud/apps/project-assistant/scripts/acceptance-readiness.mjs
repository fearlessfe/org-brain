import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const serviceRoot = fileURLToPath(new URL('../', import.meta.url))
const repositoryRoot = resolve(serviceRoot, '../../..')
const auth = ['PROJECT_ASSISTANT_AUTH_URL', 'PROJECT_ASSISTANT_AUTH_ANON_KEY']
const definitions = {
  postgres: {
    required: ['PROJECT_ASSISTANT_TEST_DATABASE_URL'],
    files: [
      'cloud/node_modules',
      'cloud/apps/project-assistant/scripts/check-postgres-test-env.mjs'
    ],
    cwd: 'cloud',
    command:
      'pnpm --filter @orca-cloud/project-assistant test:postgres --maxWorkers=1 --no-file-parallelism',
    scope: 'Isolated PostgreSQL behavior; no external identity, model, memory, or Electron'
  },
  auth: {
    required: [
      ...auth,
      'PROJECT_ASSISTANT_AUTH_SERVICE_ROLE_KEY',
      'PROJECT_ASSISTANT_AUTH_JWT_SECRET',
      'PROJECT_ASSISTANT_AUTH_ISSUER',
      'PROJECT_ASSISTANT_AUTH_AUDIENCE',
      'PROJECT_ASSISTANT_AUTH_MAILPIT_URL'
    ],
    files: ['cloud/node_modules', 'cloud/apps/project-assistant/scripts/real-auth.mjs'],
    cwd: 'cloud',
    command: 'pnpm --filter @orca-cloud/project-assistant test:real-auth',
    scope: 'Real Auth and mail; creates and deletes one test account and its mail'
  },
  model: {
    required: ['PROJECT_ASSISTANT_ANTHROPIC_API_KEY', 'PROJECT_ASSISTANT_MODEL'],
    files: ['cloud/node_modules', 'cloud/apps/project-assistant/scripts/real-model.mjs'],
    cwd: 'cloud',
    command: 'pnpm --filter @orca-cloud/project-assistant test:real-model',
    scope:
      'Real adapter extraction, counting, and streaming with synthetic data; no business persistence'
  },
  'official-memory': {
    required: [
      'PROJECT_ASSISTANT_TENCENT_CORE_URL',
      'PROJECT_ASSISTANT_TENCENT_PROXY_URL',
      'PROJECT_ASSISTANT_TENCENT_KNOWLEDGE_URL'
    ],
    files: ['cloud/node_modules', 'cloud/infra/project-assistant/official-memory/README.md'],
    blockers: [
      'Run the isolated official Core/Hub/Proxy business acceptance described in official-memory/README.md; source checks and HTTP fixtures do not prove real L0–L3, Skill, Wiki, CodeGraph or deletion'
    ],
    scope: 'TencentDB-Agent-Memory with the actual official stack and canonical PostgreSQL sources'
  },
  'desktop-auth': {
    required: [...auth, 'PROJECT_ASSISTANT_AUTH_SERVICE_ROLE_KEY'],
    files: ['node_modules', 'src/main/project-assistant/project-assistant-real-auth.test.ts'],
    cwd: '.',
    command: 'pnpm test src/main/project-assistant/project-assistant-real-auth.test.ts',
    environment: { ORCA_REAL_PROJECT_ASSISTANT_AUTH_TEST: '1' },
    scope:
      'Real Auth through the desktop client with an in-memory credential store; no Electron or OS keychain'
  },
  semantic: {
    required: [],
    files: [],
    blockers: [
      'Official-stack semantic retrieval, derived deletion/rebuild and the complete failure matrix require fresh acceptance after replacing the legacy backend'
    ],
    scope: 'A18/A19 semantic recall and derived memory deletion'
  },
  realtime: {
    required: [],
    files: [],
    blockers: [
      'Private Realtime join, publishing, revocation and two-client updates are verified in the isolated development instance; complete client network-failure recovery remains unverified'
    ],
    scope: 'A20 real Auth, business API, deployed Realtime, and two clients'
  },
  electron: {
    required: [],
    files: [],
    blockers: [
      'Hidden Electron real-backend and two-window workflows are verified on macOS; native credential/callback and Windows/Linux acceptance remain unverified'
    ],
    scope: 'Hidden Playwright CDP, real backend, OS callbacks, keychain, themes, and two windows'
  }
}

export function inspectAcceptanceReadiness({
  root = repositoryRoot,
  env = process.env,
  target = 'all',
  electronSkills = [
    join(homedir(), '.codex/skills/electron/SKILL.md'),
    join(homedir(), '.agents/skills/electron/SKILL.md')
  ]
} = {}) {
  const targets = target === 'all' ? Object.keys(definitions) : [target]
  if (targets.some((name) => !Object.hasOwn(definitions, name))) {
    return {
      status: 'invalid-target',
      acceptance: 'not-executed',
      targets: Object.keys(definitions)
    }
  }
  const checks = targets.map((name) => {
    const definition = definitions[name]
    const missing = definition.required.filter((key) => !env[key]?.trim())
    const missingFiles = definition.files.filter((path) => !existsSync(join(root, path)))
    const blockers = [...(definition.blockers ?? [])]
    if (env.ORCA_BACKGROUND_LAUNCH !== '1') blockers.push('ORCA_BACKGROUND_LAUNCH=1 is required')
    if (name === 'postgres' && !missing.length) {
      try {
        const url = new URL(env.PROJECT_ASSISTANT_TEST_DATABASE_URL)
        if (
          !['postgres:', 'postgresql:'].includes(url.protocol) ||
          !/^\/project_assistant_p02_[a-zA-Z0-9_]+$/.test(url.pathname)
        ) {
          blockers.push(
            'PostgreSQL test URL must name an isolated project_assistant_p02_* control database'
          )
        }
      } catch {
        blockers.push('PostgreSQL test URL is invalid')
      }
    }
    if (name === 'electron' && !electronSkills.some((path) => existsSync(path))) {
      blockers.push('Required electron/SKILL.md was not found in the configured skill roots')
    }
    return {
      target: name,
      status:
        missing.length || missingFiles.length || blockers.length
          ? 'blocked'
          : 'prerequisites-present',
      missing,
      missingFiles,
      blockers,
      scope: definition.scope,
      ...(definition.command
        ? {
            next: {
              cwd: definition.cwd,
              environment: { ORCA_BACKGROUND_LAUNCH: '1', ...definition.environment },
              command: definition.command
            }
          }
        : {})
    }
  })
  return {
    status: checks.some((check) => check.status === 'blocked')
      ? 'blocked'
      : 'prerequisites-present',
    acceptance: 'not-executed',
    note: 'Read-only prerequisite check. No configuration values are emitted. No network requests or child processes run. The real entry validates configuration and builds artifacts.',
    checks
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const report = inspectAcceptanceReadiness({ target: process.argv[2] ?? 'all' })
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  process.exitCode = report.status === 'prerequisites-present' ? 0 : 1
}
