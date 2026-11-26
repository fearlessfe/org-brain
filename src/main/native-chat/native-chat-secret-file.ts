import { link, lstat, mkdir, mkdtemp, open, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  restrictWindowsPathSync,
  writeRestrictedWindowsFile
} from '../../shared/secure-storage/secure-path-windows-acl'
import { loadWindowsSecurity } from '../../shared/secure-storage/windows-security-addon'
import type { NativeChatSecretUploadResult } from '../../shared/native-chat-secret'

export function nativeChatSecretDirectory(userDataPath: string): string {
  return join(userDataPath, 'chat-secrets')
}

export async function saveNativeChatSecretFile(
  userDataPath: string,
  filename: string,
  value: string,
  signal?: AbortSignal,
  shouldPublish?: () => boolean
): Promise<NativeChatSecretUploadResult> {
  const directory = nativeChatSecretDirectory(userDataPath)
  const path = join(directory, filename)
  let stagingDirectory: string | undefined
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const info = await lstat(directory)
    const windows = process.platform === 'win32'
    if (
      !info.isDirectory() ||
      (windows
        ? 'error' in loadWindowsSecurity() || !restrictWindowsPathSync(directory, true)
        : info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
    ) {
      return { kind: 'failed' }
    }
    signal?.throwIfAborted()
    stagingDirectory = await mkdtemp(join(directory, '.upload-'))
    const temporaryPath = join(stagingDirectory, 'value')
    if (windows) {
      // Verify the new file's ACL before giving it any secret bytes.
      if (!writeRestrictedWindowsFile(temporaryPath, '')) {
        return { kind: 'failed' }
      }
    }
    const file = await open(temporaryPath, windows ? 'r+' : 'wx', 0o600)
    try {
      if (!windows) {
        await file.chmod(0o600)
      }
      await file.writeFile(value, 'utf8')
      await file.sync()
    } finally {
      await file.close()
    }
    signal?.throwIfAborted()
    if (shouldPublish && !shouldPublish()) {
      return { kind: 'request-ended' }
    }
    // A hard link publishes the complete file only if the name is still free.
    await link(temporaryPath, path)
    return { kind: 'saved', path }
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EEXIST'
      ? { kind: 'exists' }
      : { kind: 'failed' }
  } finally {
    if (stagingDirectory) {
      await rm(stagingDirectory, { recursive: true, force: true }).catch(() => {})
    }
  }
}
