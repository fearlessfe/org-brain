import { randomUUID } from 'node:crypto'
import {
  NATIVE_CHAT_SECRET_REQUEST_TIMEOUT_MS,
  type NativeChatSecretReceipt,
  type NativeChatSecretRequest,
  type NativeChatSecretUploadResult,
  type NativeChatSecretUseApproval,
  type NativeChatSecretUseRequest,
  type NativeChatSecretViewResult,
  type NativeChatSecretUseStatus
} from '../../shared/native-chat-secret'

type PendingSecret = {
  request: NativeChatSecretRequest
  isCurrent: () => boolean
  finish: (status: NativeChatSecretReceipt['status']) => void
  stop: (status: 'cancelled' | 'expired') => void
  stopped?: 'cancelled' | 'expired'
  active: boolean
  signal: AbortSignal
}

const pending = new Map<string, PendingSecret>()

export function requestNativeChatSecret(
  details:
    | Omit<Extract<NativeChatSecretRequest, { kind?: 'upload' | 'view' }>, 'id'>
    | Omit<NativeChatSecretUseRequest, 'id'>,
  isCurrent: () => boolean,
  signal?: AbortSignal
): Promise<NativeChatSecretReceipt> {
  const { sessionId, credentialName } = details
  if (!isCurrent() || signal?.aborted) {
    return Promise.resolve({ status: 'unavailable', credentialName })
  }
  readPending(sessionId)
  if (pending.has(sessionId) || pending.size >= 32) {
    return Promise.resolve({ status: 'busy', credentialName })
  }
  return new Promise((resolve) => {
    const request = { ...details, id: randomUUID() }
    const controller = new AbortController()
    let ended = false
    const cancel = () => entry.stop('cancelled')
    const timer = setTimeout(() => entry.stop('expired'), NATIVE_CHAT_SECRET_REQUEST_TIMEOUT_MS)
    timer.unref()
    const entry: PendingSecret = {
      request,
      isCurrent: () => !ended && !entry.stopped && isCurrent(),
      active: false,
      signal: controller.signal,
      stop: (status) => {
        entry.stopped ??= status
        controller.abort()
        if (!entry.active) {
          entry.finish(entry.stopped)
        }
      },
      finish: (status) => {
        if (ended) {
          return
        }
        ended = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
        pending.delete(sessionId)
        resolve({ status, credentialName })
      }
    }
    pending.set(sessionId, entry)
    signal?.addEventListener('abort', cancel, { once: true })
  })
}

function readPending(sessionId: string): PendingSecret | undefined {
  const entry = pending.get(sessionId)
  if (entry && !entry.isCurrent()) {
    entry.stop('cancelled')
    return undefined
  }
  return entry
}

export function readNativeChatSecretRequest(sessionId: string): NativeChatSecretRequest | null {
  return readPending(sessionId)?.request ?? null
}

export function cancelNativeChatSecretRequest(
  address: Pick<NativeChatSecretRequest, 'id' | 'sessionId'>
): void {
  const entry = readPending(address.sessionId)
  if (entry?.request.id === address.id && !entry.active) {
    entry.finish('cancelled')
  }
}

export async function submitNativeChatSecretRequest(
  address: Pick<NativeChatSecretRequest, 'id' | 'sessionId'>,
  filename: string,
  write: (isCurrent: () => boolean) => Promise<NativeChatSecretUploadResult>
): Promise<NativeChatSecretUploadResult> {
  const entry = readPending(address.sessionId)
  if (
    entry?.request.id !== address.id ||
    (entry.request.kind !== undefined && entry.request.kind !== 'upload') ||
    entry.request.credentialName !== filename
  ) {
    return { kind: 'request-ended' }
  }
  if (entry.active) {
    return { kind: 'failed' }
  }
  entry.active = true
  try {
    const result = await write(entry.isCurrent)
    if (result.kind === 'saved') {
      entry.finish('submitted')
    }
    return result
  } finally {
    entry.active = false
    if (entry.stopped) {
      entry.finish(entry.stopped)
    }
  }
}

export async function approveNativeChatSecretUse(
  address: Pick<NativeChatSecretRequest, 'id' | 'sessionId'>,
  run: (
    request: NativeChatSecretUseRequest,
    signal: AbortSignal,
    isCurrent: () => boolean
  ) => Promise<NativeChatSecretUseStatus>
): Promise<NativeChatSecretUseApproval> {
  const entry = readPending(address.sessionId)
  if (entry?.request.id !== address.id || entry.request.kind !== 'use' || entry.active) {
    return 'request-ended'
  }
  entry.active = true
  let outcome: NativeChatSecretUseStatus
  try {
    outcome = await run(entry.request, entry.signal, entry.isCurrent)
  } catch {
    outcome = 'failed'
  }
  entry.finish(entry.stopped ?? outcome)
  return outcome
}

export async function revealNativeChatSecretRequest(
  address: Pick<NativeChatSecretRequest, 'id' | 'sessionId'>,
  read: (name: string) => Promise<Buffer | 'missing' | 'unavailable'>,
  signal?: AbortSignal
): Promise<NativeChatSecretViewResult> {
  const entry = readPending(address.sessionId)
  if (entry?.request.id !== address.id || entry.request.kind !== 'view' || entry.active) {
    return { kind: 'request-ended' }
  }
  entry.active = true
  let bytes: Buffer | undefined
  try {
    const result = await read(entry.request.credentialName)
    if (typeof result !== 'string') {
      bytes = result
    }
    if (signal?.aborted || !entry.isCurrent()) {
      entry.finish(entry.stopped ?? 'cancelled')
      return { kind: 'request-ended' }
    }
    if (typeof result === 'string') {
      entry.finish(result)
      return { kind: result }
    }
    const value = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(result)
    entry.finish('succeeded')
    return { kind: 'revealed', value }
  } catch {
    entry.finish(entry.stopped ?? 'unavailable')
    return { kind: 'unavailable' }
  } finally {
    bytes?.fill(0)
  }
}
