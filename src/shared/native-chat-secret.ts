import type { NativeChatGitAccount } from './rpc-contract/native-chat-secret-params'

export const NATIVE_CHAT_SECRET_RUNTIME_CAPABILITY = 'native-chat.secret-upload.v1'
export const NATIVE_CHAT_SECRET_REQUEST_RUNTIME_CAPABILITY = 'native-chat.secret-request.v1'
export const NATIVE_CHAT_SECRET_VIEW_RUNTIME_CAPABILITY = 'native-chat.secret-view.v1'
export const NATIVE_CHAT_SECRET_USE_RUNTIME_CAPABILITY = 'native-chat.secret-use.v1'
export const NATIVE_CHAT_SECRET_REQUEST_TIMEOUT_MS = 5 * 60 * 1000
export const NATIVE_CHAT_SECRET_COMMAND_TIMEOUT_MS = 30_000
export const NATIVE_CHAT_SECRET_MAX_BYTES = 64 * 1024
export const NATIVE_CHAT_SECRET_MAX_FILENAME_LENGTH = 120

export function isNativeChatSecretFilename(name: string): boolean {
  return (
    name.length <= NATIVE_CHAT_SECRET_MAX_FILENAME_LENGTH &&
    /^[a-z0-9][a-z0-9._-]*$/i.test(name) &&
    !name.endsWith('.') &&
    !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name)
  )
}

export type NativeChatSecretUploadResult =
  | { kind: 'saved'; path: string }
  | { kind: 'exists' | 'failed' | 'host-changed' | 'request-ended' }

type NativeChatSecretRequestAddress = {
  id: string
  sessionId: string
  credentialName: string
  reason: string
  gitAccount?: NativeChatGitAccount
}

export type NativeChatSecretDelivery = { kind: 'stdin' } | { kind: 'env'; name: string }

export type NativeChatSecretUseDetails = {
  program: string
  argv: string[]
  cwd: string
  delivery: NativeChatSecretDelivery
}

export type NativeChatSecretUseRequest = NativeChatSecretRequestAddress &
  NativeChatSecretUseDetails & { kind: 'use' }

export type NativeChatSecretRequest =
  | (NativeChatSecretRequestAddress & { kind?: 'upload' })
  | (NativeChatSecretRequestAddress & { kind: 'view' })
  | NativeChatSecretUseRequest

export type NativeChatSecretViewResult =
  | { kind: 'revealed'; value: string }
  | { kind: 'missing' | 'unavailable' | 'request-ended' }

export type NativeChatSecretUseStatus = 'succeeded' | 'failed' | 'missing' | 'unavailable'
export type NativeChatSecretUseApproval = NativeChatSecretUseStatus | 'request-ended'

export type NativeChatSecretReceipt = {
  status: 'submitted' | 'cancelled' | 'expired' | 'busy' | NativeChatSecretUseStatus
  credentialName: string
}
