import { describe, expect, it } from 'vitest'
import { loadConfig, loadMigrationConfig } from './config.js'

const runtime = {
  PROJECT_ASSISTANT_DATABASE_URL: 'postgresql://runtime:private-runtime-value@localhost/assistant',
  PROJECT_ASSISTANT_AUTH_ISSUER: 'http://localhost:18900/auth/v1',
  PROJECT_ASSISTANT_AUTH_AUDIENCE: 'authenticated',
  PROJECT_ASSISTANT_AUTH_JWT_SECRET: 'test-signing-secret-that-is-at-least-32-characters'
}

describe('explicit backend and migration configuration', () => {
  it('keeps health-only startup when no business configuration exists', () => {
    expect(loadConfig({}).backend).toEqual({ kind: 'disabled' })
  })

  it('enables the backend only with a complete configuration', () => {
    expect(loadConfig(runtime).backend).toEqual({
      kind: 'enabled',
      databaseUrl: runtime.PROJECT_ASSISTANT_DATABASE_URL,
      identity: {
        issuer: runtime.PROJECT_ASSISTANT_AUTH_ISSUER,
        audience: 'authenticated',
        jwtSecret: runtime.PROJECT_ASSISTANT_AUTH_JWT_SECRET
      }
    })
  })

  it.each(Object.keys(runtime))('rejects partial configuration missing %s', (field) => {
    const partial: NodeJS.ProcessEnv = { ...runtime }
    delete partial[field]
    expect(() => loadConfig(partial)).toThrow()
    expect(() => loadConfig({ [field]: '' })).toThrow()
  })

  it('uses only the explicit migration connection, never the runtime URL', () => {
    expect(() => loadMigrationConfig(runtime)).toThrow('PROJECT_ASSISTANT_MIGRATION_DATABASE_URL')
    const migrationUrl = 'postgresql://migration:private-migration-value@localhost/assistant'
    const env = { ...runtime, PROJECT_ASSISTANT_MIGRATION_DATABASE_URL: migrationUrl }
    expect(loadMigrationConfig(env)).toEqual({ databaseUrl: migrationUrl })
    expect(loadConfig(env).backend).toEqual(loadConfig(runtime).backend)
    expect(loadConfig({ PROJECT_ASSISTANT_MIGRATION_DATABASE_URL: migrationUrl }).backend).toEqual({
      kind: 'disabled'
    })
  })

  it.each([
    'private-runtime-value',
    'https://runtime:private-runtime-value@localhost/assistant',
    'postgresql://localhost/assistant',
    'postgresql://runtime:private-runtime-value@localhost'
  ])('rejects invalid database URLs without revealing values', (url) => {
    expect(() => loadConfig({ ...runtime, PROJECT_ASSISTANT_DATABASE_URL: url })).toThrow(
      'PROJECT_ASSISTANT_DATABASE_URL'
    )
    expect(() => loadConfig({ ...runtime, PROJECT_ASSISTANT_DATABASE_URL: url })).not.toThrow(
      'private-runtime-value'
    )
  })
})
