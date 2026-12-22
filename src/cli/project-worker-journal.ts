import { workerRegistrationsPath } from '../shared/project-worker-registration'
import { createHash, randomUUID } from 'node:crypto'
import { link, lstat, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { executionWorkerSchemas } from '../main/project-assistant/project-execution-contract-bridge'
import { z } from 'zod'
import { getDefaultUserDataPath } from './runtime/profile/metadata'
import {
  createWindowsCredentialStage,
  hardenWindowsCredentialPath
} from '../shared/secure-storage/windows-credential-file-io'

export const hostConnection = z.object({
  hostId: z.string().uuid(),
  projectId: z.string().uuid().optional(),
  endpoint: z.string().url(),
  token: z.string().regex(/^[a-f0-9]{64}$/)
})
export const workerConnection = hostConnection.extend({
  workerId: z.string().uuid(),
  hostKind: z.literal('cli').optional(),
  dispatchProtocolV2: z.boolean().optional()
})
export const { planJobSchema, jobSchema, deliverableSchema, receiptSchema } =
  executionWorkerSchemas()
export const supervisorInput = z.object({
  cwd: z.string(),
  journal: z.string(),
  endpoint: z.string().url(),
  job: jobSchema
})
export const workerDirectory = (cwd: string) =>
  join(
    workerRegistrationsPath(getDefaultUserDataPath()),
    createHash('sha256').update(cwd).digest('hex')
  )
export function fsError(error: unknown, code: string) {
  return error instanceof Error && 'code' in error && error.code === code
}
export async function readJournal<T>(file: string, schema: z.ZodType<T>) {
  try {
    return schema.parse(JSON.parse(await readFile(file, 'utf8')))
  } catch (error) {
    if (fsError(error, 'ENOENT')) {
      return null
    }
    throw error
  }
}
export async function readWorkerRegistration(file: string) {
  if (process.platform === 'win32') {
    try {
      if (!(await lstat(file)).isFile() || !(await hardenWindowsCredentialPath(file, false))) {
        throw new Error('Could not restrict the execution host registration to this user.')
      }
    } catch (error) {
      if (fsError(error, 'ENOENT')) {
        return null
      }
      throw error
    }
  }
  return readJournal(file, workerConnection)
}

export async function prepareWorkerDirectory(root: string) {
  await journalDirectory(root)
  if (
    process.platform === 'win32' &&
    (!(await lstat(root)).isDirectory() || !(await hardenWindowsCredentialPath(root, true)))
  ) {
    throw new Error('Could not restrict the execution host directory to this user.')
  }
}

export async function writeJournal(
  file: string,
  value: unknown,
  replace: boolean,
  options: { credential?: boolean } = {}
) {
  const temp = `${file}.${randomUUID()}`
  try {
    const data = JSON.stringify(value)
    if (options.credential && process.platform === 'win32') {
      if (!(await createWindowsCredentialStage(temp, data, true))) {
        throw new Error('Could not verify the private execution host registration.')
      }
    } else {
      await writeFile(temp, data, { mode: 0o600, flag: 'wx' })
    }
    await (replace ? rename(temp, file) : link(temp, file))
    return true
  } catch (error) {
    if (!replace && fsError(error, 'EEXIST')) {
      return false
    }
    throw error
  } finally {
    await rm(temp, { force: true })
  }
}
export async function journalDirectory(path: string) {
  await mkdir(path, { mode: 0o700, recursive: true })
}
export async function journalTime(path: string) {
  try {
    return (await stat(path)).mtimeMs
  } catch (error) {
    if (fsError(error, 'ENOENT')) {
      return null
    }
    throw error
  }
}
