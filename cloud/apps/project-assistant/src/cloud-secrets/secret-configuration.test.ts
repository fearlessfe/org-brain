import { expect, it } from 'vitest'
import { loadCloudSecretConfiguration } from './secret-configuration.js'

it('keeps credential tools disabled without operator configuration', () => {
  expect(loadCloudSecretConfiguration({})).toBeUndefined()
})

it('requires a separate encryption key and does not include bad configuration in errors', () => {
  const canary = 'private-wrong-encryption-key'
  expect(() => loadCloudSecretConfiguration({ PROJECT_ASSISTANT_SECRET_KEY: canary })).toThrow(
    'Invalid project assistant credential configuration'
  )
  try {
    loadCloudSecretConfiguration({ PROJECT_ASSISTANT_SECRET_KEY: canary })
  } catch (error) {
    expect(String(error)).not.toContain(canary)
  }
})

it('permits a paired loopback broker and rejects remote or incomplete broker configuration', () => {
  const base = {
    PROJECT_ASSISTANT_SECRET_KEY: 'a'.repeat(64),
    PROJECT_ASSISTANT_SECRET_EXECUTOR_KEY: 'b'.repeat(32)
  }
  const valid = { ...base, PROJECT_ASSISTANT_SECRET_EXECUTOR_URL: 'http://127.0.0.1:4325' }
  expect(loadCloudSecretConfiguration(valid)?.executorUrl).toBe(
    valid.PROJECT_ASSISTANT_SECRET_EXECUTOR_URL
  )
  expect(() => loadCloudSecretConfiguration(base)).toThrow()
  for (const url of [
    'http://example.com:4325',
    'http://127.0.0.1:4325?key=unsafe',
    'http://user:pass@localhost:4325'
  ]) {
    expect(() =>
      loadCloudSecretConfiguration({ ...base, PROJECT_ASSISTANT_SECRET_EXECUTOR_URL: url })
    ).toThrow()
  }
})
