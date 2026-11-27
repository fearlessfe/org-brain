import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createBackendHttpFixture, fixtureToken } from './backend-http-fixture.js'

const owner = randomUUID()
const users = [
  { id: owner, email: 'question@example.test' },
  { id: '91d6e148-9f57-4dd9-98fa-1fa82afb6efd', email: 'executor@example.test' },
  { id: '029b5f24-c3d5-4b5b-9cc8-c18be7b23f5e', email: 'reviewer@example.test' }
]
const fixture = await createBackendHttpFixture({
  owner,
  contributionSuggestions:
    process.argv[2] === 'plan-work'
      ? [
          { index: 0, dimension: 'decision', grade: 'insufficient', quote: 'Provider ready' },
          {
            index: 1,
            dimension: 'delivery',
            grade: 'insufficient',
            quote: 'Expiry regression test'
          }
        ]
      : undefined,
  directoryUsers: process.argv[2] === 'team-work' ? users : undefined
})
if (process.argv[2] === 'ask-user') {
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
}

const accounts = await Promise.all(
  users.map(async (user) => ({
    user: { ...user, is_anonymous: false },
    token:
      user.id === fixture.subject ? fixture.token : await fixtureToken(fixture.secret, user.id),
    refresh: `test-refresh-${user.id}`
  }))
)
const auth = createServer(async (request, response) => {
  let body = ''
  for await (const chunk of request) {
    body += String(chunk)
  }
  const command = body ? JSON.parse(body) : {}
  const access = request.headers.authorization?.replace(/^Bearer /, '')
  const selected = accounts.find(({ user, token, refresh }) =>
    command.email
      ? user.email === command.email
      : token === access || refresh === command.refresh_token
  )
  response.setHeader('Content-Type', 'application/json')
  if (!selected) {
    response.writeHead(401).end('{}')
    return
  }
  const { user, token, refresh } = selected
  const result = request.url?.startsWith('/auth/v1/user')
    ? user
    : {
        access_token: token,
        refresh_token: refresh,
        expires_in: 3600,
        token_type: 'bearer',
        user
      }
  response.end(JSON.stringify(result))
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
