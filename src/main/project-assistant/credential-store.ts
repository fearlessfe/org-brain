import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { guardedSafeStorage } from '../host/safe-storage-availability'
import { writeDurableSecureJsonFile } from '../../shared/secure-storage/secure-file'
import { StoredSessionSchema, PendingAuthSchema, type CredentialStore } from './client-protocol'

const EnvelopeSchema = z
  .object({
    version: z.literal(1),
    serviceKey: z.string().regex(/^[a-f0-9]{64}$/),
    ciphertext: z.string().min(1)
  })
  .strict()
export function createProjectAssistantCredentialStore(input: {
  userDataPath: string
  serviceKey: string
  encryption?: typeof guardedSafeStorage
}): CredentialStore {
  const serviceKey = z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .parse(input.serviceKey)
  const path = join(input.userDataPath, 'project-assistant', serviceKey, 'session.json.enc')
  const encryption = input.encryption ?? guardedSafeStorage
  function read(name: string): unknown {
    const file =
      name === 'session'
        ? path
        : join(input.userDataPath, 'project-assistant', serviceKey, 'pending-auth.json.enc')
    if (!existsSync(file)) {
      return null
    }
    if (!encryption.isEncryptionAvailable()) {
      throw new Error('Credential protection unavailable')
    }
    const envelope = EnvelopeSchema.parse(JSON.parse(readFileSync(file, 'utf8')))
    if (envelope.serviceKey !== serviceKey) {
      throw new Error('Credential service mismatch')
    }
    return JSON.parse(encryption.decryptString(Buffer.from(envelope.ciphertext, 'base64')))
  }
  function write(file: string, value: unknown) {
    if (!encryption.isEncryptionAvailable()) {
      throw new Error('Credential protection unavailable')
    }
    const ciphertext = encryption.encryptString(JSON.stringify(value)).toString('base64')
    if (!writeDurableSecureJsonFile(file, { version: 1, serviceKey, ciphertext })) {
      rmSync(file, { force: true })
      throw new Error('Credential file protection unavailable')
    }
  }
  const pendingPath = join(
    input.userDataPath,
    'project-assistant',
    serviceKey,
    'pending-auth.json.enc'
  )
  return {
    read() {
      const raw = read('session')
      return raw === null ? null : StoredSessionSchema.parse(raw)
    },
    write(session) {
      write(path, StoredSessionSchema.parse(session))
    },
    clear() {
      rmSync(path, { force: true })
    },
    readPendingAuth() {
      const raw = read('pending')
      return raw === null ? null : PendingAuthSchema.parse(raw)
    },
    writePendingAuth(flow) {
      write(pendingPath, PendingAuthSchema.parse(flow))
    },
    clearPendingAuth() {
      rmSync(pendingPath, { force: true })
    }
  }
}
