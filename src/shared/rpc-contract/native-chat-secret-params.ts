import { z } from 'zod'
import { isNativeChatSecretFilename, NATIVE_CHAT_SECRET_MAX_BYTES } from '../native-chat-secret'

const SessionId = z.string().min(1).max(256)
const CredentialName = z.string().refine(isNativeChatSecretFilename)
const VisibleCommandText = z
  .string()
  .max(4096)
  .regex(/^[^\p{Cc}\p{Cf}\u2028\u2029]*$/u)

export const NativeChatSecretRequestDetails = z.strictObject({
  credentialName: CredentialName,
  reason: z.string().trim().min(1).max(500)
})

const GitCredentialAccount = z.strictObject({
  host: z
    .string()
    .trim()
    .max(253)
    .regex(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::[0-9]{1,5})?$/i)
    .describe('Git service hostname, including a non-default port'),
  login: VisibleCommandText.trim().min(1).max(180),
  kind: z.enum(['token', 'password'])
})

export type NativeChatGitAccount = z.infer<typeof GitCredentialAccount>

const CredentialSelector = {
  credentialName: CredentialName.optional().describe('Existing reference for a named credential'),
  gitAccount: GitCredentialAccount.optional().describe('Use for a Git account password or token')
}

function hasOneSelector(input: { credentialName?: string; gitAccount?: NativeChatGitAccount }) {
  return (input.credentialName !== undefined) !== (input.gitAccount !== undefined)
}

export const NativeChatSecretLookup =
  NativeChatSecretRequestDetails.extend(CredentialSelector).refine(hasOneSelector)

const AgentIdentity = {
  sessionId: SessionId,
  spawnToken: z.string().min(1).max(256)
}

export const NativeChatSecretRequestStart = NativeChatSecretRequestDetails.extend({
  ...CredentialSelector,
  ...AgentIdentity
}).refine(hasOneSelector)

export const NativeChatSecretUse = NativeChatSecretRequestDetails.extend({
  program: VisibleCommandText.min(1),
  argv: z.array(VisibleCommandText).max(64),
  delivery: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('stdin') }),
    z.strictObject({
      kind: z.literal('env'),
      name: z.string().regex(/^[A-Z][A-Z0-9_]{0,79}$/)
    })
  ])
})

export const NativeChatSecretUseStart = NativeChatSecretUse.extend(AgentIdentity)

export const NativeChatSecretRequestRead = z.object({
  sessionId: SessionId,
  acceptsView: z.boolean().optional(),
  acceptsUse: z.boolean().optional()
})

const RequestAddress = z.object({ id: z.uuid(), sessionId: SessionId })

export const NativeChatSecretRequestCancel = RequestAddress.extend({
  expectedRuntimeId: z.string().min(1).max(256)
})

export const NativeChatSecretUpload = z.object({
  expectedRuntimeId: z.string().min(1).max(256),
  filename: CredentialName,
  request: RequestAddress.optional(),
  value: z
    .string()
    .min(1)
    .max(NATIVE_CHAT_SECRET_MAX_BYTES)
    .refine((value) => new TextEncoder().encode(value).byteLength <= NATIVE_CHAT_SECRET_MAX_BYTES)
})
