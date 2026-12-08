import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { guardedSafeStorage } from '../host/safe-storage-availability'
import { inCredentialFileOrder, stageCredentialFile } from '../credentials/credential-file-io'
import { StoredSessionSchema, PendingAuthSchema, type CredentialStore } from './client-protocol'

const EnvelopeSchema = lazyZodSchema(() =>
  z
    .object({
      version: z.literal(1),
      serviceKey: z.string().regex(/^[a-f0-9]{64}$/),
      ciphertext: z.string().min(1)
    })
    .strict()
)
export function createProjectAssistantCredentialStore(input: {
  userDataPath: string
  serviceKey: string
  encryption?: Pick<
    typeof guardedSafeStorage,
    'isEncryptionAvailable' | 'encryptString' | 'decryptString'
  >
}): CredentialStore & { flush(): Promise<void> } {
  const serviceKey = z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .parse(input.serviceKey)
  const directory = join(input.userDataPath, 'project-assistant', serviceKey)
  const path = join(directory, 'session.json.enc')
  const pendingPath = join(directory, 'pending-auth.json.enc')
  const encryption = input.encryption ?? guardedSafeStorage
  function inAccountOrder<T>(operation: () => Promise<T>): Promise<T> {
    return inCredentialFileOrder(path, operation)
  }
  async function read(file: string): Promise<unknown> {
    let contents: string
    try {
      contents = await readFile(file, 'utf8')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return null
      }
      throw error
    }
    if (!encryption.isEncryptionAvailable()) {
      throw new Error('Credential protection unavailable')
    }
    const envelope = EnvelopeSchema.parse(JSON.parse(contents))
    if (envelope.serviceKey !== serviceKey) {
      throw new Error('Credential service mismatch')
    }
    return JSON.parse(encryption.decryptString(Buffer.from(envelope.ciphertext, 'base64')))
  }
  async function write(file: string, value: unknown) {
    if (!encryption.isEncryptionAvailable()) {
      throw new Error('Credential protection unavailable')
    }
    const ciphertext = encryption.encryptString(JSON.stringify(value)).toString('base64')
    const contents = JSON.stringify({ version: 1, serviceKey, ciphertext })
    await stageCredentialFile(file, contents, {
      createDirectory: true,
      durable: true,
      requirePrivateWindowsFile: true
    })
  }
  return {
    read: () => inAccountOrder(async () => StoredSessionSchema.nullable().parse(await read(path))),
    write: (session) => inAccountOrder(() => write(path, StoredSessionSchema.parse(session))),
    clear: () => inAccountOrder(() => rm(path, { force: true })),
    readPendingAuth: () =>
      inAccountOrder(async () => PendingAuthSchema.nullable().parse(await read(pendingPath))),
    writePendingAuth: (flow) =>
      inAccountOrder(() => write(pendingPath, PendingAuthSchema.parse(flow))),
    clearPendingAuth: () => inAccountOrder(() => rm(pendingPath, { force: true })),
    flush: () => inAccountOrder(() => Promise.resolve())
  }
}
