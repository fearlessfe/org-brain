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
  it('isolates services, protects session and callback files, and restores only validated data', () => {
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
      store.write(session)
      const flow = {
        verifier: 'v'.repeat(43),
        state: 's'.repeat(43),
        expiresAt: Date.now() + 600_000
      }
      store.writePendingAuth(flow)
      const reloaded = createProjectAssistantCredentialStore({
        userDataPath: dir,
        serviceKey,
        encryption: cipher
      })
      expect(reloaded.read()).toEqual(session)
      expect(reloaded.readPendingAuth()).toEqual(flow)
      const path = join(dir, 'project-assistant', serviceKey, 'session.json.enc')
      const contents = readFileSync(path, 'utf8')
      expect(contents).not.toContain(session.accessToken)
      expect(contents).not.toContain(session.refreshToken)
      if (process.platform !== 'win32') {
        expect(statSync(path).mode & 0o777).toBe(0o600)
      }
      expect(
        createProjectAssistantCredentialStore({
          userDataPath: dir,
          serviceKey: 'b'.repeat(64),
          encryption: cipher
        }).read()
      ).toBeNull()
      store.clear()
      store.clearPendingAuth()
      expect(reloaded.read()).toBeNull()
      expect(reloaded.readPendingAuth()).toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  it('does not fall back to plaintext when OS protection is unavailable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-p10-unavailable-'))
    try {
      const store = createProjectAssistantCredentialStore({
        userDataPath: dir,
        serviceKey: 'a'.repeat(64),
        encryption: { ...encryption(), isEncryptionAvailable: () => false }
      })
      expect(() => store.write(stored())).toThrow('Credential protection unavailable')
      expect(store.read()).toBeNull()
      expect(() =>
        createProjectAssistantCredentialStore({ userDataPath: dir, serviceKey: '../account' })
      ).toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
