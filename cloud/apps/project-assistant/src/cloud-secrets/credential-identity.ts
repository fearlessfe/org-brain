import { z } from 'zod'
import { CloudCredentialIdentitySchema } from '@orca-cloud/project-assistant-contract'

export function credentialService(value: string): string {
  const text = value.trim()
  if (!text.includes('://')) {
    if (!/^[a-z0-9][a-z0-9._:[\]-]*$/i.test(text)) throw new Error('Invalid credential service')
    return text.toLowerCase()
  }
  const url = new URL(text)
  if (!url.hostname || url.username || url.password || url.search || url.hash)
    throw new Error('Invalid credential service')
  return url.host.toLowerCase()
}

export function credentialIdentity(input: unknown): z.infer<typeof CloudCredentialIdentitySchema> {
  const identity = CloudCredentialIdentitySchema.parse(input)
  return {
    ...identity,
    service: credentialService(identity.service),
    ...(identity.account ? { account: identity.account.trim() } : {})
  }
}
