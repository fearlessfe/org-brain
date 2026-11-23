import { expect, it } from 'vitest'
import { NativeChatSecretLookup } from '../../shared/rpc-contract/native-chat-secret-params'
import { resolveChatCredential } from './native-chat-git-account'

it('keeps Git hosts, ports, logins and credential types distinct', () => {
  const gitAccount = { host: 'git.example.org', login: 'alice', kind: 'token' }
  const name = (account: typeof gitAccount) =>
    resolveChatCredential(NativeChatSecretLookup.parse({ gitAccount: account, reason: 'Inspect' }))
      .credentialName
  expect(name(gitAccount)).toBe(name({ ...gitAccount, host: 'GIT.EXAMPLE.ORG' }))
  for (const different of [
    { host: 'elsewhere.example.org' },
    { host: 'git.example.org:8443' },
    { login: 'bob' },
    { kind: 'password' }
  ]) {
    expect(name(gitAccount)).not.toBe(name({ ...gitAccount, ...different }))
  }
  expect(
    NativeChatSecretLookup.safeParse({
      gitAccount,
      credentialName: 'deploy-token',
      reason: 'Inspect'
    }).success
  ).toBe(false)
  expect(NativeChatSecretLookup.safeParse({ reason: 'Inspect' }).success).toBe(false)
})
