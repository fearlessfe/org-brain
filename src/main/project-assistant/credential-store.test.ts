import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
vi.mock('../host/safe-storage-availability', () => ({ guardedSafeStorage: {} }))
import { createProjectAssistantCredentialStore } from './credential-store'
import { stored } from './client-test-fixture'

function encryption() {
  const key = randomBytes(32)
  return {
    isEncryptionAvailable: () => true,
    encryptString(value: string) {
      const nonce = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, nonce)
      const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
      return Buffer.concat([nonce, cipher.getAuthTag(), body])
    },
    decryptString(value: Buffer) {
      const decipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12))
      decipher.setAuthTag(value.subarray(12, 28))
      return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString('utf8')
    }
  }
}
describe('project assistant encrypted credentials', () => {
  it('isolates services, protects session and callback files, and restores only validated data', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-p10-store-'))
    try {
      const serviceKey = 'a'.repeat(64)
      const cipher = encryption()
      const store = createProjectAssistantCredentialStore({
        userDataPath: dir,
        serviceKey,
        encryption: cipher
      })
      const session = stored()
      await store.write(session)
      const flow = {
        verifier: 'v'.repeat(43),
        state: 's'.repeat(43),
        expiresAt: 1_800_000_000_000
      }
      await store.writePendingAuth(flow)
      const reloaded = createProjectAssistantCredentialStore({
        userDataPath: dir,
        serviceKey,
        encryption: cipher
      })
      expect(await reloaded.read()).toEqual(session)
      expect(await reloaded.readPendingAuth()).toEqual(flow)
      const path = join(dir, 'project-assistant', serviceKey, 'session.json.enc')
      const contents = readFileSync(path, 'utf8')
      expect(contents).not.toContain(session.accessToken)
      expect(contents).not.toContain(session.refreshToken)
      if (process.platform !== 'win32') {
        expect(statSync(path).mode & 0o777).toBe(0o600)
      }
      expect(
        await createProjectAssistantCredentialStore({
          userDataPath: dir,
          serviceKey: 'b'.repeat(64),
          encryption: cipher
        }).read()
      ).toBeNull()
      await store.clear()
      await store.clearPendingAuth()
      expect(await reloaded.read()).toBeNull()
      expect(await reloaded.readPendingAuth()).toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  it('preserves sign-out when a credential write is still pending on disk', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-p10-logout-'))
    try {
      const options = { userDataPath: dir, serviceKey: 'a'.repeat(64), encryption: encryption() }
      const store = createProjectAssistantCredentialStore(options)
      const write = store.write(stored())
      const reopened = createProjectAssistantCredentialStore(options)
      const clear = reopened.clear()
      const read = store.read()
      await reopened.flush()
      expect(await reopened.read()).toBeNull()
      await Promise.all([write, clear])
      expect(await read).toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  it('does not fall back to plaintext when OS protection is unavailable', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-p10-unavailable-'))
    try {
      const store = createProjectAssistantCredentialStore({
        userDataPath: dir,
        serviceKey: 'a'.repeat(64),
        encryption: { ...encryption(), isEncryptionAvailable: () => false }
      })
      await expect(store.write(stored())).rejects.toThrow('Credential protection unavailable')
      expect(await store.read()).toBeNull()
      expect(() =>
        createProjectAssistantCredentialStore({ userDataPath: dir, serviceKey: '../account' })
      ).toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
