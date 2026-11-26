import { createHash } from 'node:crypto'
import { chmod, lstat, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { restrictWindowsPathSync } from '../../shared/secure-storage/secure-path-windows-acl'
import { createFakeWindowsSecurity } from '../../shared/secure-storage/windows-security-addon.test-fixture'
import {
  resetWindowsSecurityLoadForTests,
  setWindowsSecurityForTests
} from '../../shared/secure-storage/windows-security-addon'
import { nativeChatSecretDirectory, saveNativeChatSecretFile } from './native-chat-secret-file'
import {
  resolveNativeChatSecretCommand,
  runNativeChatSecretCommand
} from './native-chat-secret-use'

const credentialName = 'deploy-token'
const secret = '\uFEFFtest-key\r\n  é  '
const digest = createHash('sha256').update(secret).digest('hex')
const inspectChild = `
const { createHash } = require('node:crypto')
const { fstatSync, readFileSync } = require('node:fs')
const [mode, digest] = process.argv.slice(1)
const value = mode === 'env' ? process.env.DEPLOY_TOKEN : readFileSync(0, 'utf8')
if (!value || process.env.ORCA_TEST_AMBIENT_TOKEN || process.argv.some(arg => arg.includes(value))) {
  process.exit(11)
}
if (process.platform !== 'win32' && (![1, 2].every(fd => fstatSync(fd).isCharacterDevice()))) {
  process.exit(13)
}
process.stdout.write(value)
process.stderr.write(value)
if (createHash('sha256').update(value).digest('hex') !== digest) process.exitCode = 12
`

let userDataPath: string
let program: string

beforeEach(async () => {
  userDataPath = await mkdtemp(join(await realpath(tmpdir()), 'orca-secret-use-'))
  const resolved = await resolveNativeChatSecretCommand(process.execPath, userDataPath)
  if (!resolved) {
    throw new Error('Could not resolve the test Node executable')
  }
  program = resolved
  if (process.platform === 'win32') {
    setWindowsSecurityForTests(createFakeWindowsSecurity())
  }
})

afterEach(async () => {
  vi.unstubAllEnvs()
  if (process.platform === 'win32') {
    resetWindowsSecurityLoadForTests()
  }
  await rm(userDataPath, { recursive: true, force: true })
})

async function saveCredential(): Promise<void> {
  const result = await saveNativeChatSecretFile(userDataPath, credentialName, secret)
  if (result.kind !== 'saved') {
    throw new Error(`Could not save the test credential: ${result.kind}`)
  }
  // The test ACL fixture tracks paths, whereas real Windows hard links share their DACL.
  if (process.platform === 'win32') {
    expect(restrictWindowsPathSync(result.path, false)).toBe(true)
  }
}

function commandOptions() {
  return { userDataPath, program, cwd: userDataPath, credentialName, isCurrent: () => true }
}

it.each([{ kind: 'stdin' }, { kind: 'env', name: 'DEPLOY_TOKEN' }] as const)(
  'runs the approved command with the stored value on $kind and returns only status',
  async (delivery) => {
    vi.stubEnv('ORCA_TEST_AMBIENT_TOKEN', 'unrelated-value')
    await saveCredential()
    await expect(
      runNativeChatSecretCommand({
        ...commandOptions(),
        delivery,
        argv: ['-e', inspectChild, delivery.kind, digest]
      })
    ).resolves.toBe('succeeded')
    await expect(
      runNativeChatSecretCommand({
        ...commandOptions(),
        delivery,
        argv: ['-e', inspectChild, delivery.kind, 'incorrect-digest']
      })
    ).resolves.toBe('failed')
  }
)

it('refuses an expired approval before spawning the command', async () => {
  await saveCredential()
  const marker = join(userDataPath, 'started')
  let checks = 0
  await expect(
    runNativeChatSecretCommand({
      ...commandOptions(),
      isCurrent: () => ++checks === 1,
      delivery: { kind: 'stdin' },
      argv: ['-e', 'require("node:fs").writeFileSync(process.argv[1], "started")', marker]
    })
  ).resolves.toBe('unavailable')
  await expect(lstat(marker)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('refuses implicit executable lookup and distinguishes a missing credential', async () => {
  await expect(resolveNativeChatSecretCommand('node', userDataPath)).resolves.toBeNull()
  await expect(resolveNativeChatSecretCommand(userDataPath, userDataPath)).resolves.toBeNull()
  await expect(
    runNativeChatSecretCommand({ ...commandOptions(), argv: [], delivery: { kind: 'stdin' } })
  ).resolves.toBe('missing')
})

it.skipIf(process.platform === 'win32')(
  'refuses symlinks and non-private credential files',
  async () => {
    const directory = nativeChatSecretDirectory(userDataPath)
    const path = join(directory, credentialName)
    const target = join(userDataPath, 'outside')
    await mkdir(directory, { mode: 0o700 })
    await writeFile(target, secret, { mode: 0o600 })
    await symlink(target, path)
    const command = { ...commandOptions(), argv: [], delivery: { kind: 'stdin' as const } }
    await expect(runNativeChatSecretCommand(command)).resolves.toBe('unavailable')
    await rm(path)
    await writeFile(path, secret)
    await chmod(path, 0o644)
    await expect(runNativeChatSecretCommand(command)).resolves.toBe('unavailable')
  }
)
