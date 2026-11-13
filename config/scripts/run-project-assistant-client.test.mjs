import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clientEnvironment } from './run-project-assistant-client.mjs'

const configuration = {
  PROJECT_ASSISTANT_API_URL: 'http://127.0.0.1:4319',
  PROJECT_ASSISTANT_AUTH_URL: 'http://localhost:18900/auth/v1',
  PROJECT_ASSISTANT_AUTH_ANON_KEY: 'public-key',
  PROJECT_ASSISTANT_AUTH_CALLBACK_URL: 'orca://project-assistant/auth-callback'
}
test('does not pass inherited backend secrets into the desktop client', () => {
  const env = clientEnvironment(configuration, {
    PATH: '/test',
    ORCA_BACKGROUND_LAUNCH: '1',
    PROJECT_ASSISTANT_DATABASE_URL: 'private-database',
    PROJECT_ASSISTANT_ANTHROPIC_API_KEY: 'private-model-key',
    PROJECT_ASSISTANT_AUTH_SERVICE_ROLE_KEY: 'private-admin-key'
  })
  assert.deepEqual(env, { PATH: '/test', ORCA_BACKGROUND_LAUNCH: '1', ...configuration })
})
test('rejects a server configuration rather than exposing its secrets', () => {
  assert.throws(
    () => clientEnvironment({ ...configuration, PROJECT_ASSISTANT_AUTH_JWT_SECRET: 'secret' }),
    /non-client fields/
  )
})
test('rejects partial configuration before launching Electron', () => {
  assert.throws(
    () => clientEnvironment({ ...configuration, PROJECT_ASSISTANT_API_URL: '' }),
    /missing PROJECT_ASSISTANT_API_URL/
  )
  assert.throws(() => clientEnvironment([]), /JSON object/)
  assert.throws(
    () => clientEnvironment({ ...configuration, PROJECT_ASSISTANT_CLIENT_TIMEOUT_MS: 30000 }),
    /must be strings/
  )
})
