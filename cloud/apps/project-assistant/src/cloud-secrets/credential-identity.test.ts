import { expect, it } from 'vitest'
import { credentialIdentity, credentialService } from './credential-identity.js'
import { cloudSecretToolCatalog } from './model-tools.js'

it('matches a repository URL and its login site without merging accounts or ports', () => {
  expect(credentialService('https://Git.CoWithAI.com/group/repo.git')).toBe('git.cowithai.com')
  expect(credentialService('git.cowithai.com')).toBe('git.cowithai.com')
  expect(credentialService('https://git.cowithai.com:8443')).toBe('git.cowithai.com:8443')
  expect(
    credentialIdentity({ service: 'https://git.cowithai.com/', account: 'root', kind: 'password' })
  ).toEqual({ service: 'git.cowithai.com', account: 'root', kind: 'password' })
  for (const service of [
    'https://root:password@git.test',
    'https://git.test/?token=secret',
    'https://git.test/#secret',
    'not a service',
    ''
  ])
    expect(() => credentialService(service)).toThrow()
})

it('opens secure forms using service and account without a user-supplied credential name', () => {
  const tools = cloudSecretToolCatalog('claude-sonnet-4-5')
  const upload = tools.find((tool) => tool.name === 'orca_request_secret')
  expect(upload?.input_schema).toMatchObject({
    properties: {
      service: { type: 'string' },
      account: { type: 'string' },
      kind: { type: 'string' }
    },
    required: expect.arrayContaining(['service', 'kind', 'reason'])
  })
  expect(JSON.stringify(upload?.input_schema)).not.toContain('credentialName')
  expect(tools.some((tool) => tool.name === 'orca_find_credentials')).toBe(true)
})
