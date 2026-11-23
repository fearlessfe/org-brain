import { createHash } from 'node:crypto'
import type { z } from 'zod'
import type { NativeChatSecretLookup } from '../../shared/rpc-contract/native-chat-secret-params'

export function resolveChatCredential(input: z.infer<typeof NativeChatSecretLookup>) {
  if (input.gitAccount) {
    const gitAccount = { ...input.gitAccount, host: input.gitAccount.host.toLowerCase() }
    const identity = JSON.stringify([gitAccount.host, gitAccount.login, gitAccount.kind])
    const digest = createHash('sha256').update(identity).digest('hex')
    return { credentialName: `git-account-${digest}`, reason: input.reason, gitAccount }
  }
  if (input.credentialName === undefined) {
    throw new Error('Missing credential selector')
  }
  return { credentialName: input.credentialName, reason: input.reason }
}
