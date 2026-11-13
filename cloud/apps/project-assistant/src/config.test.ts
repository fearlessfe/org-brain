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
    expect(loadConfig(runtime).backend).toMatchObject({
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

describe('runtime component configuration', () => {
  it('selects the memory backend explicitly and rejects unknown providers', () => {
    const memory = {
      ...runtime,
      PROJECT_ASSISTANT_MEMORY_URL: 'http://127.0.0.1:18914',
      PROJECT_ASSISTANT_MEMORY_API_KEY: 'fixture-key',
      PROJECT_ASSISTANT_MEMORY_SERVICE_ID: 'fixture-service'
    }
    expect(loadConfig(memory).backend).toMatchObject({ memory: { provider: 'memory-core' } })
    expect(
      loadConfig({ ...memory, PROJECT_ASSISTANT_MEMORY_PROVIDER: 'memory-core' }).backend
    ).toEqual(loadConfig(memory).backend)
    expect(() =>
      loadConfig({ ...memory, PROJECT_ASSISTANT_MEMORY_PROVIDER: 'other-backend' })
    ).toThrow('configuration')
    expect(() =>
      loadConfig({ ...runtime, PROJECT_ASSISTANT_MEMORY_PROVIDER: 'memory-core' })
    ).toThrow('configuration')
  })
  it('keeps model, memory and realtime explicitly disabled without component credentials', () => {
    expect(loadConfig(runtime).backend).toMatchObject({
      model: { kind: 'disabled' },
      memory: { kind: 'disabled' },
      realtime: { kind: 'disabled' },
      limits: { inputTokens: 24000, contextTokens: 12000, outputTokens: 8000, leaseMs: 30000 }
    })
  })
  it.each([
    { PROJECT_ASSISTANT_MODEL: 'model-only' },
    { PROJECT_ASSISTANT_EXTRACTION_OUTPUT_TOKENS: '8000' },
    { PROJECT_ASSISTANT_MEMORY_URL: 'https://memory.invalid' },
    { PROJECT_ASSISTANT_MEMORY_SEMANTIC_PROTOCOL: 'orca-semantic-v1' },
    { PROJECT_ASSISTANT_REALTIME_PUBLISH_URL: 'https://realtime.invalid/api/broadcast' },
    { PROJECT_ASSISTANT_OUTPUT_TOKENS: '8001' },
    { PROJECT_ASSISTANT_INPUT_TOKENS: '100', PROJECT_ASSISTANT_CONTEXT_TOKENS: '101' }
  ])('rejects partial components and invalid limits', (component) => {
    expect(() => loadConfig({ ...runtime, ...component })).toThrow('configuration')
  })
  it('requires an explicit supported semantic protocol while retaining the old configuration', () => {
    const memory = {
      ...runtime,
      PROJECT_ASSISTANT_MEMORY_URL: 'http://127.0.0.1:18914',
      PROJECT_ASSISTANT_MEMORY_API_KEY: 'fixture-key',
      PROJECT_ASSISTANT_MEMORY_SERVICE_ID: 'fixture-service'
    }
    expect(loadConfig(memory).backend).toMatchObject({
      memory: { configuration: { recallMode: 'semantic' } }
    })
    expect(
      loadConfig({ ...memory, PROJECT_ASSISTANT_MEMORY_SEMANTIC_PROTOCOL: 'orca-semantic-v1' })
        .backend
    ).toMatchObject({ memory: { configuration: { semanticProtocol: 'orca-semantic-v1' } } })
    expect(() =>
      loadConfig({ ...memory, PROJECT_ASSISTANT_MEMORY_SEMANTIC_PROTOCOL: 'unknown' })
    ).toThrow('configuration')
  })
  it('configures extraction output separately while preserving the existing default', () => {
    const model = {
      ...runtime,
      PROJECT_ASSISTANT_ANTHROPIC_API_KEY: 'fixture-key',
      PROJECT_ASSISTANT_MODEL: 'model'
    }
    expect(loadConfig(model).backend).toMatchObject({
      model: { configuration: { extractionMaxOutputTokens: 4000 } }
    })
    expect(
      loadConfig({ ...model, PROJECT_ASSISTANT_EXTRACTION_OUTPUT_TOKENS: '8000' }).backend
    ).toMatchObject({
      model: { configuration: { extractionMaxOutputTokens: 8000 } },
      limits: { outputTokens: 8000 }
    })
    for (const value of ['0', '8001', '1.5', '', 'private-invalid-value']) {
      expect(() =>
        loadConfig({ ...model, PROJECT_ASSISTANT_EXTRACTION_OUTPUT_TOKENS: value })
      ).toThrow('configuration')
      expect(() =>
        loadConfig({ ...model, PROJECT_ASSISTANT_EXTRACTION_OUTPUT_TOKENS: value })
      ).not.toThrow(value || 'fixture-key')
    }
  })
  it('does not echo component credentials or accept insecure model endpoints', () => {
    expect(() =>
      loadConfig({
        ...runtime,
        PROJECT_ASSISTANT_ANTHROPIC_API_KEY: 'private-value',
        PROJECT_ASSISTANT_MODEL: 'model',
        PROJECT_ASSISTANT_ANTHROPIC_BASE_URL: 'http://remote.invalid'
      })
    ).toThrow('configuration')
    expect(() =>
      loadConfig({ ...runtime, PROJECT_ASSISTANT_REALTIME_SERVICE_ROLE_KEY: 'private-value' })
    ).not.toThrow('private-value')
    expect(() =>
      loadConfig({
        PROJECT_ASSISTANT_ANTHROPIC_API_KEY: 'fixture-key',
        PROJECT_ASSISTANT_MODEL: 'model'
      })
    ).toThrow('require business database')
  })
})
