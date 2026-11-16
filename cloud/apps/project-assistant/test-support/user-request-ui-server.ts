import { createServer } from 'node:http'
import { once } from 'node:events'
import { createBackendHttpFixture } from './backend-http-fixture.js'

const fixture = await createBackendHttpFixture()
fixture.setModelTool('ask_user', {
  questions: [
    {
      id: 'platform',
      prompt: 'Which platform should we build?',
      options: [{ label: 'Web', description: 'Start in the browser' }, { label: 'Desktop' }],
      multiple: false
    }
  ]
})
const auth = createServer(async (request, response) => {
  for await (const _chunk of request) {
  }
  const user = { id: fixture.subject, email: 'question@example.test', is_anonymous: false }
  response.setHeader('Content-Type', 'application/json')
  response.end(
    JSON.stringify(
      request.url?.startsWith('/auth/v1/user')
        ? user
        : {
            access_token: fixture.token,
            refresh_token: 'test-refresh',
            expires_in: 3600,
            token_type: 'bearer',
            user
          }
    )
  )
})
auth.listen(0, '127.0.0.1')
await once(auth, 'listening')
const address = auth.address()
if (!address || typeof address === 'string') throw new Error('Missing auth listener')
process.stdout.write(
  JSON.stringify({
    PROJECT_ASSISTANT_API_URL: fixture.base,
    PROJECT_ASSISTANT_AUTH_URL: `http://127.0.0.1:${address.port}/auth/v1`,
    PROJECT_ASSISTANT_AUTH_ANON_KEY: 'isolated-public-key',
    PROJECT_ASSISTANT_AUTH_CALLBACK_URL: 'orca://project-assistant/auth-callback',
    PROJECT_ASSISTANT_ALLOW_DEVELOPMENT_LOOPBACK: '1',
    ORCA_BACKGROUND_LAUNCH: '1'
  }) + '\n'
)
process.stdin.resume()
process.stdin.once('end', () => {
  void (async () => {
    auth.closeAllConnections()
    await new Promise<void>((resolve) => auth.close(() => resolve()))
    await fixture.close()
  })().catch(() => {
    process.exitCode = 1
  })
})
