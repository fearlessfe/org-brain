import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { inCredentialFileOrder, stageCredentialFile } from '../credentials/credential-file-io'
import { guardedSafeStorage } from '../host/safe-storage-availability'
import { normalizeApiOrigin, projectScopeKey } from './workspace-local-project-sync-store'

const CredentialEnvelopeSchema = lazyZodSchema(() =>
  z
    .object({
      version: z.literal(1),
      serviceKey: z.string().regex(/^[a-f0-9]{64}$/),
      ciphertext: z.string().min(1)
    })
    .strict()
)

const StoredHostCredentialSchema = lazyZodSchema(() =>
  z
    .object({
      apiOrigin: z.string().min(1).max(512),
      subject: z.string().min(1).max(256),
      projectId: z.string().uuid(),
      hostId: z.string().uuid(),
      token: z.string().regex(/^[a-f0-9]{64}$/),
      endpoint: z.string().url(),
      workerId: z.string().uuid()
    })
    .strict()
)

export type StoredHostCredential = z.infer<typeof StoredHostCredentialSchema>

const StoredHostTombstoneSchema = lazyZodSchema(() =>
  z
    .object({
      apiOrigin: z.string().min(1).max(512),
      subject: z.string().min(1).max(256),
      projectId: z.string().uuid(),
      revokedHostId: z.string().uuid(),
      code: z.string().min(1).max(128),
      message: z.string().min(1).max(512),
      revokedAt: z.string().min(1).max(64)
    })
    .strict()
)

export type StoredHostTombstone = z.infer<typeof StoredHostTombstoneSchema>

const StoredHostCredentialMapSchema = lazyZodSchema(() =>
  z
    .object({
      version: z.literal(1),
      hosts: z.record(z.string(), StoredHostCredentialSchema),
      tombstones: z.record(z.string(), StoredHostTombstoneSchema).optional()
    })
    .strict()
)

type StoredHostCredentialMap = z.infer<typeof StoredHostCredentialMapSchema>

const ServiceKeySchema = lazyZodSchema(() => z.string().regex(/^[a-f0-9]{64}$/))

export type DesktopExecutionHostCredentialStore = ReturnType<
  typeof createDesktopExecutionHostCredentialStore
>

export function createDesktopExecutionHostCredentialStore(input: {
  credentialPath: string
  apiOrigin: string
  serviceKey: string
}) {
  const normalizedApiOrigin = normalizeApiOrigin(input.apiOrigin)
  const serviceKey = ServiceKeySchema.parse(input.serviceKey)
  // Fallback when OS safeStorage is unavailable; never written unencrypted to disk.
  const volatileCredentials = new Map<string, StoredHostCredential>()
  const volatileTombstones = new Map<string, StoredHostTombstone>()

  function inOrder<T>(operation: () => Promise<T>): Promise<T> {
    return inCredentialFileOrder(input.credentialPath, operation)
  }

  function scopeKey(subject: string, projectId: string): string {
    return projectScopeKey({
      apiOrigin: normalizedApiOrigin,
      subject,
      cloudProjectId: projectId
    })
  }

  async function readMap(): Promise<StoredHostCredentialMap> {
    if (!guardedSafeStorage.isEncryptionAvailable()) {
      return {
        version: 1,
        hosts: Object.fromEntries(volatileCredentials.entries()),
        ...(volatileTombstones.size > 0
          ? { tombstones: Object.fromEntries(volatileTombstones.entries()) }
          : {})
      }
    }
    let contents: string
    try {
      contents = await readFile(input.credentialPath, 'utf8')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return { version: 1, hosts: {} }
      }
      throw error
    }
    try {
      const envelope = CredentialEnvelopeSchema.parse(JSON.parse(contents))
      if (envelope.serviceKey !== serviceKey) {
        return { version: 1, hosts: {} }
      }
      const decrypted = guardedSafeStorage.decryptString(Buffer.from(envelope.ciphertext, 'base64'))
      return StoredHostCredentialMapSchema.parse(JSON.parse(decrypted))
    } catch {
      return { version: 1, hosts: {} }
    }
  }

  async function writeMap(map: StoredHostCredentialMap): Promise<void> {
    const validated = StoredHostCredentialMapSchema.parse(map)
    if (!guardedSafeStorage.isEncryptionAvailable()) {
      volatileCredentials.clear()
      for (const [key, value] of Object.entries(validated.hosts)) {
        volatileCredentials.set(key, value)
      }
      volatileTombstones.clear()
      for (const [key, value] of Object.entries(validated.tombstones ?? {})) {
        volatileTombstones.set(key, value)
      }
      return
    }
    const ciphertext = guardedSafeStorage
      .encryptString(JSON.stringify(validated))
      .toString('base64')
    const contents = JSON.stringify({ version: 1, serviceKey, ciphertext })
    await stageCredentialFile(input.credentialPath, contents, {
      createDirectory: true,
      durable: true,
      requirePrivateWindowsFile: true
    })
  }

  return {
    read(subject: string, projectId: string): Promise<StoredHostCredential | null> {
      return inOrder(async () => {
        const map = await readMap()
        const entry = map.hosts[scopeKey(subject, projectId)]
        if (
          !entry ||
          normalizeApiOrigin(entry.apiOrigin) !== normalizedApiOrigin ||
          entry.subject !== subject ||
          entry.projectId !== projectId
        ) {
          return null
        }
        return entry
      })
    },
    save(credential: StoredHostCredential): Promise<void> {
      return inOrder(async () => {
        const map = await readMap()
        const key = projectScopeKey({
          apiOrigin: credential.apiOrigin,
          subject: credential.subject,
          cloudProjectId: credential.projectId
        })
        map.hosts[key] = credential
        if (map.tombstones && key in map.tombstones) {
          delete map.tombstones[key]
        }
        await writeMap(map)
      })
    },
    remove(subject: string, projectId: string): Promise<void> {
      return inOrder(async () => {
        const map = await readMap()
        const key = scopeKey(subject, projectId)
        if (!(key in map.hosts)) {
          return
        }
        delete map.hosts[key]
        await writeMap(map)
      })
    },
    readTombstone(subject: string, projectId: string): Promise<StoredHostTombstone | null> {
      return inOrder(async () => {
        const map = await readMap()
        const entry = map.tombstones?.[scopeKey(subject, projectId)]
        if (
          !entry ||
          normalizeApiOrigin(entry.apiOrigin) !== normalizedApiOrigin ||
          entry.subject !== subject ||
          entry.projectId !== projectId
        ) {
          return null
        }
        return entry
      })
    },
    tombstone(record: StoredHostTombstone): Promise<void> {
      return inOrder(async () => {
        const map = await readMap()
        const key = projectScopeKey({
          apiOrigin: record.apiOrigin,
          subject: record.subject,
          cloudProjectId: record.projectId
        })
        delete map.hosts[key]
        map.tombstones = {
          ...map.tombstones,
          [key]: { ...record, apiOrigin: normalizeApiOrigin(record.apiOrigin) }
        }
        await writeMap(map)
      })
    },
    clearTombstone(subject: string, projectId: string): Promise<void> {
      return inOrder(async () => {
        const map = await readMap()
        const key = scopeKey(subject, projectId)
        if (!map.tombstones || !(key in map.tombstones)) {
          return
        }
        delete map.tombstones[key]
        await writeMap(map)
      })
    },
    clearVolatile(): void {
      volatileCredentials.clear()
      volatileTombstones.clear()
    }
  }
}
