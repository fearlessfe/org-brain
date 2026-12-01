import { constants, type BigIntStats } from 'node:fs'
import { access, lstat, open, realpath, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import {
  isNativeChatSecretFilename,
  NATIVE_CHAT_SECRET_COMMAND_TIMEOUT_MS,
  NATIVE_CHAT_SECRET_MAX_BYTES,
  type NativeChatSecretUseDetails,
  type NativeChatSecretUseStatus
} from '../../shared/native-chat-secret'
import { loadWindowsSecurityAsync } from '../../shared/secure-storage/windows-security-addon'
import { findSecureDaclViolation } from '../../shared/secure-storage/windows-secure-dacl'
import {
  pickAllowedEnv,
  RUNTIME_ENV_ALLOWLIST
} from '../ai-vault/scan-service/session-scanner-service-env'
import { isENOENT } from '../filesystem/local-file-io/filesystem-path-containment'
import {
  LOCAL_READ_OPEN_FLAGS,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'
import { nativeChatSecretDirectory } from './native-chat-secret-file'

const SECRET_OPEN_FLAGS = LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0)
const SHELL_NAMES = /^(?:ash|bash|cmd|csh|dash|fish|ksh|nu|powershell|pwsh|sh|tcsh|zsh)(?:\.exe)?$/i

function admissibleProgram(program: string): boolean {
  return (
    isAbsolute(program) &&
    !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(program) &&
    !SHELL_NAMES.test(basename(program)) &&
    (process.platform !== 'win32' ||
      (/^[a-z]:[\\/]/i.test(program) && extname(program).toLowerCase() === '.exe'))
  )
}

export async function resolveNativeChatSecretCommand(
  program: string,
  cwd: string
): Promise<string | null> {
  if (!admissibleProgram(program) || !isAbsolute(cwd)) {
    return null
  }
  try {
    const resolved = await realpath(program)
    if (!admissibleProgram(resolved)) {
      return null
    }
    const [executable, workspace, workspacePath] = await Promise.all([
      stat(resolved),
      stat(cwd),
      realpath(cwd),
      access(resolved, process.platform === 'win32' ? constants.F_OK : constants.X_OK)
    ])
    return executable.isFile() && workspace.isDirectory() && workspacePath === cwd ? resolved : null
  } catch {
    return null
  }
}

function sameFile(left: BigIntStats, right: BigIntStats): boolean {
  return left.ino !== 0n && left.ino === right.ino && left.dev === right.dev
}

async function isPrivate(path: string, stats: BigIntStats, isDirectory: boolean): Promise<boolean> {
  if (process.platform !== 'win32') {
    return Number(stats.uid) === process.getuid?.() && (stats.mode & 0o077n) === 0n
  }
  const security = await loadWindowsSecurityAsync()
  return (
    !('error' in security) &&
    findSecureDaclViolation(security.addon.getDaclAces(path), security.userSid, isDirectory) ===
      null
  )
}

export async function readNativeChatSecret(
  userDataPath: string,
  name: string
): Promise<Buffer | 'missing' | 'unavailable'> {
  if (!isNativeChatSecretFilename(name)) {
    return 'unavailable'
  }
  const directory = nativeChatSecretDirectory(userDataPath)
  const path = join(directory, name)
  try {
    const originalDirectory = await lstat(directory, { bigint: true })
    if (
      !originalDirectory.isDirectory() ||
      !(await isPrivate(directory, originalDirectory, true))
    ) {
      return 'unavailable'
    }
    const original = await lstat(path, { bigint: true })
    if (!original.isFile()) {
      return 'unavailable'
    }
    const handle = await open(path, SECRET_OPEN_FLAGS)
    try {
      const opened = await handle.stat({ bigint: true })
      const [current, currentDirectory] = await Promise.all([
        lstat(path, { bigint: true }),
        lstat(directory, { bigint: true })
      ])
      if (
        !opened.isFile() ||
        !sameFile(original, opened) ||
        !current.isFile() ||
        !sameFile(current, opened) ||
        !currentDirectory.isDirectory() ||
        !sameFile(originalDirectory, currentDirectory) ||
        !(await isPrivate(path, opened, false)) ||
        opened.size === 0n ||
        opened.size > NATIVE_CHAT_SECRET_MAX_BYTES
      ) {
        return 'unavailable'
      }
      const bytes = await readLocalFileBounded(
        handle,
        NATIVE_CHAT_SECRET_MAX_BYTES,
        Number(opened.size)
      )
      return bytes.length ? bytes : 'unavailable'
    } finally {
      await handle.close()
    }
  } catch (error) {
    return isENOENT(error) ? 'missing' : 'unavailable'
  }
}

type RunSecretCommandOptions = NativeChatSecretUseDetails & {
  userDataPath: string
  credentialName: string
  signal?: AbortSignal
  isCurrent: () => boolean
}

export async function runNativeChatSecretCommand({
  userDataPath,
  credentialName,
  program,
  argv,
  cwd,
  delivery,
  signal,
  isCurrent
}: RunSecretCommandOptions): Promise<NativeChatSecretUseStatus> {
  if (signal?.aborted || !isCurrent()) {
    return 'unavailable'
  }
  const bytes = await readNativeChatSecret(userDataPath, credentialName)
  if (typeof bytes === 'string') {
    return bytes
  }
  try {
    const resolved = await resolveNativeChatSecretCommand(program, cwd)
    if (resolved !== program || signal?.aborted || !isCurrent()) {
      return 'unavailable'
    }
    const value = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    bytes.fill(0)
    if (delivery.kind === 'env' && value.includes('\0')) {
      return 'unavailable'
    }
    const env = pickAllowedEnv(
      RUNTIME_ENV_ALLOWLIST.filter((key) => delivery.kind !== 'env' || key !== delivery.name),
      process.env,
      process.platform
    )
    if (delivery.kind === 'env') {
      env[delivery.name] = value
    }
    const result = await runProcess({
      program: resolved,
      args: argv,
      cwd,
      env,
      ...(delivery.kind === 'stdin' ? { input: value } : {}),
      // Discard output at the OS boundary in case the approved program echoes the credential.
      stdio: [delivery.kind === 'stdin' ? 'pipe' : 'ignore', 'ignore', 'ignore'],
      timeoutMs: NATIVE_CHAT_SECRET_COMMAND_TIMEOUT_MS,
      terminationBarrier: true,
      signal
    })
    return result.code === 0 && !result.timedOut && !signal?.aborted ? 'succeeded' : 'failed'
  } catch {
    return 'failed'
  } finally {
    bytes.fill(0)
  }
}
