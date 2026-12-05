import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { isNativeChatSecretFilename, NATIVE_CHAT_SECRET_MAX_BYTES } from '../native-chat-secret'

const SessionId = lazyZodSchema(() => z.string().min(1).max(256))
const CredentialName = lazyZodSchema(() => z.string().refine(isNativeChatSecretFilename))
const VisibleCommandText = lazyZodSchema(() =>
  z
    .string()
    .max(4096)
    .regex(/^[^\p{Cc}\p{Cf}\u2028\u2029]*$/u)
)

export const NativeChatSecretRequestDetails = lazyZodSchema(() =>
  z.strictObject({
    credentialName: CredentialName,
    reason: z.string().trim().min(1).max(500)
  })
)

const GitCredentialAccount = lazyZodSchema(() =>
  z.strictObject({
    host: z
      .string()
      .trim()
      .max(253)
      .regex(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::[0-9]{1,5})?$/i)
      .describe('Git service hostname, including a non-default port'),
    login: VisibleCommandText.trim().min(1).max(180),
    kind: z.enum(['token', 'password'])
  })
)

export type NativeChatGitAccount = z.infer<typeof GitCredentialAccount>

const CredentialSelector = lazyZodSchema(() =>
  z.object({
    credentialName: CredentialName.optional().describe('Existing reference for a named credential'),
    gitAccount: GitCredentialAccount.optional().describe('Use for a Git account password or token')
  })
)

function hasOneSelector(input: { credentialName?: string; gitAccount?: NativeChatGitAccount }) {
  return (input.credentialName !== undefined) !== (input.gitAccount !== undefined)
}

export const NativeChatSecretLookup = lazyZodSchema(() =>
  NativeChatSecretRequestDetails.extend(CredentialSelector.shape).refine(hasOneSelector)
)

const AgentIdentity = lazyZodSchema(() =>
  z.object({
    sessionId: SessionId,
    spawnToken: z.string().min(1).max(256)
  })
)

export const NativeChatSecretRequestStart = lazyZodSchema(() =>
  NativeChatSecretRequestDetails.extend({
    ...CredentialSelector.shape,
    ...AgentIdentity.shape
  }).refine(hasOneSelector)
)

export const NativeChatSecretUse = lazyZodSchema(() =>
  NativeChatSecretRequestDetails.extend({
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
)

export const NativeChatSecretUseStart = lazyZodSchema(() =>
  NativeChatSecretUse.extend(AgentIdentity.shape)
)

export const NativeChatSecretRequestRead = lazyZodSchema(() =>
  z.object({
    sessionId: SessionId,
    acceptsView: z.boolean().optional(),
    acceptsUse: z.boolean().optional()
  })
)

const RequestAddress = lazyZodSchema(() => z.object({ id: z.uuid(), sessionId: SessionId }))

export const NativeChatSecretRequestCancel = lazyZodSchema(() =>
  RequestAddress.extend({
    expectedRuntimeId: z.string().min(1).max(256)
  })
)

export const NativeChatSecretUpload = lazyZodSchema(() =>
  z.object({
    expectedRuntimeId: z.string().min(1).max(256),
    filename: CredentialName,
    request: RequestAddress.optional(),
    value: z
      .string()
      .min(1)
      .max(NATIVE_CHAT_SECRET_MAX_BYTES)
      .refine((value) => new TextEncoder().encode(value).byteLength <= NATIVE_CHAT_SECRET_MAX_BYTES)
  })
)
